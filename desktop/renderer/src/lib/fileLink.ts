/** 本地文件链接（file://）相关的纯函数：回复正文里找链接、链接转本机路径。无 DOM 依赖，可单测。 */

/** 回复正文里第一个本地文件链接（CR 报告等交付物）：产物栏内嵌展示、对话里点开用 */
export function textFileLink(text?: string | null): string | null {
  if (!text) return null;
  const m = /file:\/\/[^\s"'`<>()\]}，。；：、！？]+/i.exec(text);
  return m ? m[0].replace(/[.,;。]+$/, "") : null;
}

/** file:// 链接转本机路径（Windows：file:///C:/a%20b.html → C:\a b.html）；不是 file 链接返回 null */
export function fileUrlToPath(href: string): string | null {
  let u: URL;
  try {
    u = new URL(href);
  } catch {
    return null;
  }
  if (u.protocol !== "file:") return null;
  let p: string;
  try {
    p = decodeURIComponent(u.pathname);
  } catch {
    return null;
  }
  if (u.hostname && u.hostname !== "localhost") return `\\\\${u.hostname}\\${p.replace(/^\/+/, "").replace(/\//g, "\\")}`;
  if (/^\/[a-zA-Z]:\//.test(p)) p = p.slice(1);
  if (/^[a-zA-Z]:\//.test(p)) p = p.replace(/\//g, "\\");
  return p || null;
}
