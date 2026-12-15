import type { Msg } from "../core/types";

/**
 * 各厂商回复里「可见正文 vs 思考链」的统一抽取。
 * 不按厂商名分支：凡是 OpenAI 兼容 / Anthropic Messages 常见字段都认。
 * 规则：有正式正文用正文；正文为空时用思考链顶上，避免界面「已回复」却空白。
 */

/** string / null / 多模态 parts[] → 纯文本（跳过 thinking/reasoning 类 part） */
export function textOf(v: unknown): string {
  if (typeof v === "string") return v;
  if (Array.isArray(v)) {
    return v
      .map(p => {
        if (typeof p === "string") return p;
        if (!p || typeof p !== "object") return "";
        const t = String((p as any).type ?? "text").toLowerCase();
        if (isReasoningPartType(t)) return "";
        if (typeof (p as any).text === "string") return (p as any).text;
        if (typeof (p as any).content === "string") return (p as any).content;
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

function isReasoningPartType(t: string): boolean {
  return t === "thinking" || t === "reasoning" || t === "redacted_thinking" || t === "reasoning_content";
}

/** content parts 里的思考类片段 */
function reasoningFromParts(v: unknown): string {
  if (!Array.isArray(v)) return "";
  return v
    .map(p => {
      if (!p || typeof p !== "object") return "";
      const t = String((p as any).type ?? "").toLowerCase();
      if (!isReasoningPartType(t)) return "";
      return textOf((p as any).thinking ?? (p as any).text ?? (p as any).reasoning ?? (p as any).content);
    })
    .filter(Boolean)
    .join("\n");
}

/**
 * OpenAI Chat Completions 兼容 message → Msg。
 * 覆盖：DeepSeek / 智谱 / 通义 / Kimi / OpenRouter / 各类中转的 reasoning_content、reasoning 等字段。
 */
export function assistantFromOpenAIMessage(msg: any): Msg {
  const raw = textOf(msg?.content);
  const reasoning =
    textOf(msg?.reasoning_content ?? msg?.reasoning ?? msg?.reasoning_text) || reasoningFromParts(msg?.content);
  return withVisibleText(raw, reasoning);
}

/**
 * Anthropic Messages content blocks → Msg。
 * text 优先；若只有 thinking（例如 max_tokens 在思考阶段耗尽），用思考文本顶上。
 * thinking / redacted_thinking 整块进 contentBlocks，多轮原样回传（含 signature）。
 */
export function assistantFromAnthropicBlocks(blocks: any[]): Msg {
  const list = Array.isArray(blocks) ? blocks : [];
  const raw = list
    .filter(b => b?.type === "text")
    .map(b => String(b.text ?? ""))
    .join("");
  const thinkingBlocks = list.filter(b => b?.type === "thinking" || b?.type === "redacted_thinking");
  const reasoning = thinkingBlocks
    .filter(b => b?.type === "thinking")
    .map(b => String(b.thinking ?? ""))
    .filter(Boolean)
    .join("\n");
  const m = withVisibleText(raw, reasoning);
  if (thinkingBlocks.length) m.contentBlocks = thinkingBlocks;
  return m;
}

function withVisibleText(raw: string, reasoning: string): Msg {
  return {
    role: "assistant",
    content: raw || reasoning,
    ...(reasoning ? { reasoning } : {}),
  };
}

/** content 是否只是从 reasoning 顶上来的（回传时不要再当正文发一遍） */
export function contentIsReasoningFallback(m: Msg): boolean {
  return !!(m.reasoning && m.content === m.reasoning);
}
