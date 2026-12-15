import type { ProgressKind, ToolCall } from "../core/types";
import { safeParseArgs } from "./http";

const REASONING_FIELDS = ["reasoning_content", "reasoning", "reasoning_text"] as const;

/** 流式累积：正文 / 思考 / 工具调用分开（对齐 Flowship pi-ai openai-completions） */
export class OpenAIStreamAccumulator {
  content = "";
  reasoning = "";
  usage?: { input: number; output: number; total: number; cached?: number };
  private tools = new Map<number, { id: string; name: string; args: string }>();
  private reasoningField: (typeof REASONING_FIELDS)[number] | null = null;

  /** 吃一个 SSE chunk；有增量时回调（thinking / text） */
  push(chunk: any, onDelta?: (text: string, kind: ProgressKind) => void): void {
    if (chunk?.usage) {
      const u = chunk.usage;
      // 上游报告的缓存命中（OpenAI: prompt_tokens_details.cached_tokens；DeepSeek: prompt_cache_hit_tokens）
      const cached = Number(u.prompt_tokens_details?.cached_tokens ?? u.prompt_cache_hit_tokens ?? u.cached_tokens ?? 0);
      this.usage = {
        input: u.prompt_tokens ?? 0,
        output: u.completion_tokens ?? 0,
        total: u.total_tokens ?? (u.prompt_tokens ?? 0) + (u.completion_tokens ?? 0),
        ...(cached > 0 ? { cached } : {}),
      };
    }
    const choice = chunk?.choices?.[0];
    if (!choice) return;
    // 少数兼容实现把整段 message 放在最终帧（无 delta）
    if (choice.message && !choice.delta) {
      const msg = choice.message;
      if (typeof msg.content === "string" && msg.content && !this.content) {
        this.content = msg.content;
        onDelta?.(msg.content, "text");
      }
      for (const f of REASONING_FIELDS) {
        const v = msg[f];
        if (typeof v === "string" && v && !this.reasoning) {
          this.reasoning = v;
          onDelta?.(v, "thinking");
          break;
        }
      }
      return;
    }
    const delta = choice.delta;
    if (!delta || typeof delta !== "object") return;

    if (typeof delta.content === "string" && delta.content.length) {
      this.content += delta.content;
      onDelta?.(delta.content, "text");
    }

    // 多家同时回 reasoning_content + reasoning 时只认第一个非空字段，避免重复
    if (!this.reasoningField) {
      for (const f of REASONING_FIELDS) {
        const v = (delta as any)[f];
        if (typeof v === "string" && v.length) {
          this.reasoningField = f;
          break;
        }
      }
    }
    if (this.reasoningField) {
      const v = (delta as any)[this.reasoningField];
      if (typeof v === "string" && v.length) {
        this.reasoning += v;
        onDelta?.(v, "thinking");
      }
    }

    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const i = typeof tc.index === "number" ? tc.index : 0;
        const cur = this.tools.get(i) ?? { id: "", name: "", args: "" };
        if (tc.id) cur.id = String(tc.id);
        if (tc.function?.name) cur.name = String(tc.function.name);
        if (typeof tc.function?.arguments === "string") cur.args += tc.function.arguments;
        this.tools.set(i, cur);
      }
    }
  }

  toolCalls(): ToolCall[] | undefined {
    if (!this.tools.size) return undefined;
    return [...this.tools.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, t], i) => ({
        id: t.id || `call_${i}`,
        name: t.name,
        args: safeParseArgs(t.args),
      }));
  }
}
