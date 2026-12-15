import type { Msg } from "../core/types";

/**
 * 各厂商回复里「可见正文 vs 思考链」的统一抽取。
 * 不按厂商名分支：凡是 OpenAI 兼容 / Anthropic Messages 常见字段都认。
 *
 * 原则：
 * - content = 正式正文（给用户看的）
 * - reasoning = 思考草稿（折叠进「思考」，不当正文糊一脸）
 * - 正文为空时，只尝试从思考末尾抽一小段「像结论」的话；抽不到就留空，绝不整篇思考当回复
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
  return withParts(raw, reasoning);
}

/**
 * Anthropic Messages content blocks → Msg。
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
  const m = withParts(raw, reasoning);
  if (thinkingBlocks.length) m.contentBlocks = thinkingBlocks;
  return m;
}

function withParts(raw: string, reasoning: string): Msg {
  return {
    role: "assistant",
    content: raw,
    ...(reasoning ? { reasoning } : {}),
  };
}

/**
 * 给界面 / finish 用的「该展示的正文」：
 * 有正式 content 用 content；没有则从思考末尾抽结论；再没有就空串（由上层提示「没有正文」）。
 */
export function displayText(m: Pick<Msg, "content" | "reasoning">): string {
  const raw = (m.content ?? "").trim();
  if (raw) return raw;
  const extracted = extractAnswerFromReasoning(m.reasoning ?? "");
  if (extracted) return extracted;
  if ((m.reasoning ?? "").trim()) return "（本轮只有思考过程、没有正式结论。请展开上方「工作过程」里的「思考」查看。）";
  return "";
}

/** 从思考草稿末尾抠「像结论」的一小段；抠不到返回空（不要整篇 CoT） */
export function extractAnswerFromReasoning(r: string): string {
  const s = r.trim();
  if (!s) return "";
  // 「最终结论：xxx」可同行；「结论\nxxx」也可跨行
  const marker =
    /(?:^|\n)(?:#{1,3}\s*)?(?:最终(?:答案|结论|回复|结果)?|结论|总结|答复|Answer|Final(?:\s+Answer)?)\s*[:：]\s*/gi;
  let cut = -1;
  let m: RegExpExecArray | null;
  while ((m = marker.exec(s))) cut = m.index + m[0].length;
  if (cut >= 0) {
    const tail = s.slice(cut).trim();
    if (tail.length >= 4 && !looksLikePlanning(tail)) return clamp(tail, 4000);
  }
  const parts = s
    .split(/\n{2,}/)
    .map(p => p.trim())
    .filter(Boolean);
  if (parts.length >= 2) {
    const last = parts[parts.length - 1]!;
    if (!looksLikePlanning(last) && last.length >= 20 && last.length <= 2000) return last;
  }
  return "";
}

function looksLikePlanning(t: string): boolean {
  return /^(so i need|wait\b|i need to|let me |接下来|首先|然后我|我需要|正在|先看|先查|等等)/i.test(t.trim());
}

function clamp(t: string, n: number): string {
  return t.length > n ? t.slice(0, n) + "\n…（已截断）" : t;
}

/** 回传时：正式正文为空、只有思考 → content 应发 null，reasoning_content 原样带上 */
export function contentIsReasoningFallback(m: Msg): boolean {
  return !!(m.reasoning && !(m.content ?? "").trim());
}
