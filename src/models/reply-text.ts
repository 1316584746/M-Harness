import type { Msg } from "../core/types";

/**
 * 各厂商回复里「可见正文 vs 思考链」的统一抽取。
 * 不按厂商名分支：凡是 OpenAI 兼容 / Anthropic Messages 常见字段都认。
 *
 * 原则：
 * - content = 正式正文（给用户看的）
 * - reasoning = 思考草稿（折叠进「思考」）
 * - 正文为空时，尽量从思考末尾抽出可读结论；再没有也不要让界面一片空白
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
 * 把 content 里的 `<think>…</think>` / `<thinking>…` 拆出来（不少国产模型把思考塞进 content）。
 */
export function peelThinkTags(text: string): { visible: string; thinking: string } {
  if (!text) return { visible: "", thinking: "" };
  const chunks: string[] = [];
  const re = /<\s*(?:think|thinking|reason(?:ing)?)\s*>([\s\S]*?)<\s*\/\s*(?:think|thinking|reason(?:ing)?)\s*>/gi;
  let visible = text.replace(re, (_m, inner: string) => {
    if (String(inner).trim()) chunks.push(String(inner).trim());
    return "\n";
  });
  const unclosed = /<\s*(?:think|thinking)\s*>([\s\S]*)$/i.exec(visible);
  if (unclosed && !/<\s*\/\s*(?:think|thinking)\s*>/i.test(unclosed[0])) {
    if (unclosed[1].trim()) chunks.push(unclosed[1].trim());
    visible = visible.slice(0, unclosed.index);
  }
  return { visible: visible.replace(/\n{3,}/g, "\n\n").trim(), thinking: chunks.join("\n\n") };
}

/**
 * OpenAI Chat Completions 兼容 message → Msg。
 * 覆盖：DeepSeek / 智谱 / 通义 / Kimi / OpenRouter / 各类中转的 reasoning_content、reasoning 等字段。
 */
export function assistantFromOpenAIMessage(msg: any): Msg {
  const peeled = peelThinkTags(textOf(msg?.content));
  const reasoning =
    textOf(msg?.reasoning_content ?? msg?.reasoning ?? msg?.reasoning_text) ||
    reasoningFromParts(msg?.content) ||
    peeled.thinking;
  return withParts(peeled.visible, reasoning);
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
  const peeled = peelThinkTags(raw);
  const thinkingBlocks = list.filter(b => b?.type === "thinking" || b?.type === "redacted_thinking");
  const reasoning = [
    thinkingBlocks
      .filter(b => b?.type === "thinking")
      .map(b => String(b.thinking ?? ""))
      .filter(Boolean)
      .join("\n"),
    peeled.thinking,
  ]
    .filter(Boolean)
    .join("\n");
  const m = withParts(peeled.visible, reasoning);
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
 * 有正式 content 用 content；没有则从思考末尾抽结论；再没有就给出可读摘录，避免「已回复」却空白。
 */
export function displayText(m: Pick<Msg, "content" | "reasoning">): string {
  const peeled = peelThinkTags(m.content ?? "");
  const raw = peeled.visible.trim();
  const reasoning = [m.reasoning, peeled.thinking].filter(Boolean).join("\n").trim();
  if (raw) return raw;
  const extracted = extractAnswerFromReasoning(reasoning);
  if (extracted) return extracted;
  const tail = usableReasoningTail(reasoning);
  if (tail) return tail;
  if (reasoning) return "（本轮只有思考过程、没有正式结论。请展开上方「工作过程」里的「思考」查看。）";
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
    if (!looksLikePlanning(last) && last.length >= 20 && last.length <= 4000) return last;
    // 放宽：末段较长时即使有一点「接下来」口吻，也当作结论（很多模型不写「结论：」）
    if (last.length >= 80 && last.length <= 4000) return last;
  }
  return "";
}

/** 思考链很长但抽不出标记时：给用户看末尾一段，总比空白强 */
function usableReasoningTail(r: string): string {
  const s = r.trim();
  if (s.length < 120) return "";
  const parts = s
    .split(/\n{2,}/)
    .map(p => p.trim())
    .filter(Boolean);
  if (parts.length >= 1) {
    const last = parts[parts.length - 1]!;
    if (last.length >= 40) return clamp(last, 3000);
  }
  return clamp(s.slice(-2000).trim(), 3000);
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

/**
 * 入库 / 推事件前把「只有思考」物化成可见正文：
 * - 拆 content 里的 think 标签
 * - promote=true（终局、不再调工具）且 content 仍空：把思考里抽出的结论写进 content
 * - 中途要调工具时 promote=false，只拆标签，避免把「我该调用 xx」草稿提升成结论
 */
export function materializeAssistantMessage(m: Msg, opts?: { promote?: boolean }): Msg {
  const peeled = peelThinkTags(m.content ?? "");
  const reasoning = [m.reasoning, peeled.thinking].filter(Boolean).join("\n").trim();
  let content = peeled.visible.trim();
  if (!content && reasoning && opts?.promote !== false) {
    const shown = displayText({ content: "", reasoning });
    if (shown && !shown.startsWith("（本轮只有思考")) content = shown;
  }
  return {
    ...m,
    content,
    ...(reasoning ? { reasoning } : {}),
  };
}
