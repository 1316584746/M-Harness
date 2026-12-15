import type { ModelAdapter, ModelReply, Msg, ToolCall, ToolSpec } from "../core/types";
import { postJson, safeParseArgs, toJsonSchema } from "./http";
import { loadImages } from "./images";

export interface OpenAICompatOptions {
  id: string;
  /** 例如 https://api.openai.com/v1 、https://api.deepseek.com 、各类中转地址 */
  baseURL: string;
  apiKey: string;
  model: string;
  temperature?: number;
  extraHeaders?: Record<string, string>;
  /** 额外请求体字段（如 reasoning_effort、thinking 等厂商私有参数） */
  extraBody?: Record<string, unknown>;
}

/**
 * OpenAI Chat Completions 兼容适配器。
 * 一个适配器覆盖：OpenAI / Codex 系列模型 / DeepSeek / 通义 / Kimi / 智谱 / Ollama / vLLM / 各类中转。
 */
export function openaiCompat(o: OpenAICompatOptions): ModelAdapter {
  const url = o.baseURL.replace(/\/+$/, "") + "/chat/completions";
  return {
    id: o.id,
    async chat(messages, tools, signal): Promise<ModelReply> {
      const body: Record<string, unknown> = {
        model: o.model,
        messages: messages.map(toWire),
        ...(o.temperature !== undefined ? { temperature: o.temperature } : {}),
        ...o.extraBody,
      };
      if (tools.length) {
        body.tools = tools.map(toWireTool);
      }
      const json = await postJson(
        url,
        { authorization: `Bearer ${o.apiKey}`, ...o.extraHeaders },
        body,
        signal,
      );
      const msg = json?.choices?.[0]?.message;
      if (!msg) throw new Error(`响应缺少 choices：${JSON.stringify(json).slice(0, 300)}`);

      const toolCalls: ToolCall[] | undefined = msg.tool_calls?.length
        ? msg.tool_calls.map((c: any) => ({
            id: c.id,
            name: c.function?.name,
            args: safeParseArgs(c.function?.arguments),
          }))
        : undefined;
      const u = json.usage;
      return {
        message: assistantFromOpenAIMessage(msg),
        toolCalls,
        usage: u
          ? { input: u.prompt_tokens ?? 0, output: u.completion_tokens ?? 0, total: u.total_tokens ?? 0 }
          : undefined,
      };
    },
  };
}

/**
 * 从 OpenAI 兼容的 message 抽出可见正文。
 * 智谱 GLM-5.3-Flash 等强制思考模型常把内容放在 reasoning_content，content 为空；
 * 只读 content 会导致界面「已回复」但正文空白。DeepSeek R1 同类字段也走这里。
 */
export function assistantFromOpenAIMessage(msg: any): Msg {
  const raw = textOf(msg?.content);
  const reasoning = textOf(msg?.reasoning_content ?? msg?.reasoning);
  return {
    role: "assistant",
    // 有正式正文用正文；没有就用思考链顶上，避免白屏
    content: raw || reasoning,
    ...(reasoning ? { reasoning } : {}),
  };
}

/** string / null / 多模态 parts[] → 纯文本 */
export function textOf(v: unknown): string {
  if (typeof v === "string") return v;
  if (Array.isArray(v)) {
    return v
      .map(p => {
        if (typeof p === "string") return p;
        if (p && typeof p === "object") {
          if (typeof (p as any).text === "string") return (p as any).text;
          if (typeof (p as any).content === "string") return (p as any).content;
        }
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

function toWireTool(t: ToolSpec) {
  return { type: "function", function: { name: t.name, description: t.description, parameters: toJsonSchema(t) } };
}

function toWire(m: Msg): Record<string, unknown> {
  if (m.role === "tool") return { role: "tool", tool_call_id: m.toolCallId, content: m.content };
  if (m.role === "assistant") {
    // content 若是从 reasoning 顶上来的，回传时 content 留空，reasoning_content 原样带上（智谱保留式思考要求）
    const fromReasoningOnly = !!(m.reasoning && m.content === m.reasoning);
    const out: Record<string, unknown> = {
      role: "assistant",
      content: fromReasoningOnly ? null : m.content || null,
      ...(m.reasoning ? { reasoning_content: m.reasoning } : {}),
    };
    if (m.toolCalls?.length) {
      out.tool_calls = m.toolCalls.map(c => ({
        id: c.id,
        type: "function",
        function: { name: c.name, arguments: JSON.stringify(c.args ?? {}) },
      }));
    }
    return out;
  }
  if (m.role === "user" && m.images?.length) {
    const imgs = loadImages(m.images);
    if (imgs.length) {
      return {
        role: "user",
        content: [
          ...(m.content ? [{ type: "text", text: m.content }] : []),
          ...imgs.map(i => ({ type: "image_url", image_url: { url: `data:${i.mime};base64,${i.data}` } })),
        ],
      };
    }
  }
  return { role: m.role, content: m.content };
}
