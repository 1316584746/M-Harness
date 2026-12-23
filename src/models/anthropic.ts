import type { ModelAdapter, ModelReply, Msg, ToolCall } from "../core/types";
import { newOpenCodeSession, opencodeHeaders } from "./endpoint";
import { postJson, toJsonSchema } from "./http";
import { loadImages } from "./images";
import { assistantFromAnthropicBlocks, contentIsReasoningFallback } from "./reply-text";

export interface AnthropicOptions {
  id: string;
  apiKey: string;
  model: string;
  baseURL?: string;
  maxTokens?: number;
  temperature?: number;
}

export { assistantFromAnthropicBlocks } from "./reply-text";

/** 试过 prompt caching 被对方拒绝（400）的端点+模型：以后不再带 cache_control（进程内记忆，重启后重新试一次） */
const NO_CACHE = new Set<string>();

/** Anthropic Messages API 适配器（也适用于兼容 Anthropic 协议的中转 / 部分国产模型的 Anthropic 端点） */
export function anthropic(o: AnthropicOptions): ModelAdapter {
  const base = (o.baseURL ?? "https://api.anthropic.com").replace(/\/+$/, "");
  const official = /^https?:\/\/api\.anthropic\.com$/i.test(base);
  const url = base + "/v1/messages";
  const ocHeaders = opencodeHeaders(base, newOpenCodeSession());
  return {
    id: o.id,
    async chat(messages, tools, signal): Promise<ModelReply> {
      const system = messages
        .filter(m => m.role === "system")
        .map(m => m.content)
        .join("\n\n");
      // 官方只认 x-api-key；Anthropic 兼容地址有的认 x-api-key，有的认 Bearer，两个都带
      const headers = { "x-api-key": o.apiKey, "anthropic-version": "2023-06-01", ...(official ? {} : { authorization: `Bearer ${o.apiKey}` }), ...ocHeaders };
      // prompt caching：system 与工具定义每步重发且基本不变，打上 cache_control 后命中部分按缓存价计费。
      // 所有 Anthropic 协议端点都试（官方 + 中转）；对方明确拒绝（400）就去掉缓存重试一次，并记住该端点以后不再带——
      // 切换任何模型都自动享受缓存，又不会因为某个中转不认字段而整段不可用
      const cacheKey = `${base}|${o.model}`;
      const useCache = !NO_CACHE.has(cacheKey);
      const build = (cache: boolean): Record<string, unknown> => {
        const cc = { type: "ephemeral" };
        const body: Record<string, unknown> = {
          model: o.model,
          max_tokens: o.maxTokens ?? 4096,
          messages: toWireMessages(messages.filter(m => m.role !== "system"), cache),
        };
        if (system) body.system = cache ? [{ type: "text", text: system, cache_control: cc }] : system;
        if (o.temperature !== undefined) body.temperature = o.temperature;
        if (tools.length) {
          body.tools = tools.map(t => ({ name: t.name, description: t.description, input_schema: toJsonSchema(t) }));
          if (cache) (body.tools as Array<Record<string, unknown>>).at(-1)!.cache_control = cc;
        }
        return body;
      };
      let json: any;
      try {
        // retries: 0——失败重试由上层 loop 的 withRetry 统一做（已有退避），适配器内再叠一层只会把整份上下文重复发好几遍
        json = await postJson(url, headers, build(useCache), signal, 0);
      } catch (e: any) {
        // 带缓存的请求被拒绝（400）：去掉缓存再试一次；这次通了就记住该端点不认缓存，后面不再带
        if (!useCache || signal.aborted || !/\b400\b/.test(String(e?.message ?? ""))) throw e;
        try {
          json = await postJson(url, headers, build(false), signal, 0);
          NO_CACHE.add(cacheKey);
        } catch {
          throw e;
        }
      }
      const blocks: any[] = json?.content ?? [];
      const message = assistantFromAnthropicBlocks(blocks);
      const toolCalls: ToolCall[] = blocks
        .filter(b => b.type === "tool_use")
        .map(b => ({ id: b.id, name: b.name, args: b.input ?? {} }));
      const u = json.usage;
      return {
        message,
        toolCalls: toolCalls.length ? toolCalls : undefined,
        usage: u
          ? {
              input: u.input_tokens ?? 0,
              output: u.output_tokens ?? 0,
              total: (u.input_tokens ?? 0) + (u.output_tokens ?? 0),
              ...(u.cache_read_input_tokens > 0 ? { cached: u.cache_read_input_tokens } : {}),
            }
          : undefined,
      };
    },
  };
}

/** Anthropic 要求 user/assistant 交替；连续的 tool 结果合并进同一条 user 消息。cacheTail 时给最后一个块打缓存标记（官方端点才传） */
function toWireMessages(msgs: Msg[], cacheTail = false): Array<{ role: "user" | "assistant"; content: any }> {
  const out: Array<{ role: "user" | "assistant"; content: any }> = [];
  const push = (role: "user" | "assistant", blocks: any[]) => {
    const last = out[out.length - 1];
    if (last && last.role === role) last.content.push(...blocks);
    else out.push({ role, content: blocks });
  };
  for (const m of msgs) {
    if (m.role === "user") {
      push("user", [
        ...loadImages(m.images).map(i => ({ type: "image", source: { type: "base64", media_type: i.mime, data: i.data } })),
        { type: "text", text: m.content },
      ]);
    } else if (m.role === "assistant") {
      const blocks: any[] = [];
      // 思考块（含 signature）必须原样回传，不能丢、不能改
      if (Array.isArray(m.contentBlocks)) blocks.push(...m.contentBlocks);
      // 正文若是从 thinking 顶上来的，不要再塞一份 text，避免重复
      if (m.content && !contentIsReasoningFallback(m)) blocks.push({ type: "text", text: m.content });
      for (const c of m.toolCalls ?? []) blocks.push({ type: "tool_use", id: c.id, name: c.name, input: c.args ?? {} });
      if (blocks.length) push("assistant", blocks);
    } else if (m.role === "tool") {
      push("user", [{ type: "tool_result", tool_use_id: m.toolCallId, content: m.content }]);
    }
  }
  // 最后一个块打缓存标记：本轮后续步骤都带着这段相同前缀，命中后只付缓存读取价（不足下限时服务端自动跳过）
  if (cacheTail && out.length) {
    const last = out[out.length - 1]!;
    const block = last.content.at(-1);
    if (block && typeof block === "object") last.content[last.content.length - 1] = { ...block, cache_control: { type: "ephemeral" } };
  }
  return out;
}
