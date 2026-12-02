/**
 * 粘贴进来的大段文本：输入框 / 对话里只显示一张卡片（标题 = 第一行），不全量铺开。
 * 纯展示用，不存成文件；全文随消息一起记在这一轮里，发送时原样接在消息后面给模型。
 */
export interface PasteRef {
  id: string;
  /** 卡片标题：文本的第一行 */
  title: string;
  text: string;
  chars: number;
  lines: number;
}

/** 超过这个字数或行数的粘贴，自动收成卡片 */
export const PASTE_MIN_CHARS = 1500;
export const PASTE_MIN_LINES = 20;
export const MAX_PASTES = 5;

export const countLines = (t: string) => (t ? t.split(/\r\n|\r|\n/).length : 0);

/** 这段粘贴的文字算不算「大文本」 */
export function isBigText(t: string): boolean {
  return t.length >= PASTE_MIN_CHARS || countLines(t) >= PASTE_MIN_LINES;
}

/** 卡片标题：第一行非空文字，太长截断 */
export function pasteTitle(t: string): string {
  const first = t.split(/\r\n|\r|\n/).find(l => l.trim())?.trim() ?? "粘贴的文本";
  return first.length > 60 ? first.slice(0, 60) + "…" : first;
}

export function makePaste(text: string, id: string): PasteRef {
  return { id, title: pasteTitle(text), text, chars: text.length, lines: countLines(text) };
}

/** 卡片上的说明：「3,214 字 · 86 行」 */
export const pasteMeta = (p: Pick<PasteRef, "chars" | "lines">) => `${p.chars.toLocaleString("en-US")} 字 · ${p.lines} 行`;

/** 发给模型的内容：把每段粘贴的全文原样接在消息后面 */
export function pasteBlock(pastes: PasteRef[] | undefined): string {
  if (!pastes?.length) return "";
  return `\n\n${pastes.map(p => `【用户粘贴的文本：${p.title}（${pasteMeta(p)}）】\n${p.text}\n【粘贴文本结束】`).join("\n\n")}`;
}
