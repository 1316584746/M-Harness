/**
 * 把「换行全丢了」的 Markdown 尽量还原成原来的样子。
 *
 * 为什么需要：外部 Agent 的回复是一小段一小段流过来的，旧版本会把只有换行的片段丢掉，
 * 已经存下来的历史回复里，标题、列表、表格就挤在了一行（`##` 和 `**` 原样露出来，表格变成一串 `||`）。
 * 新版本已经不再丢了，但历史里的那些修不回来，这里在显示时按「几乎不会误伤」的几种特征补回换行。
 *
 * 只处理「整段文字一个换行都没有、又很长、还带有明显的 Markdown 痕迹」的情况；正常带换行的回复原样返回。
 */

const MIN_LEN = 120;

export function repairFlatMarkdown(text: string): string {
  if (text.length < MIN_LEN || text.includes("\n")) return text;
  const hasTable = /\|\s*:?-{3,}:?\s*\|/.test(text);
  const hasHeading = /(^|[。！？.!?：:）)`*\]])\s*#{1,4}\s?\S/.test(text);
  const hasBoldItem = /[。！？.!?]\s*\*\*\d+[.、]/.test(text);
  if (!hasTable && !hasHeading && !hasBoldItem) return text;

  let s = text;
  // 标题：前面是句末（或开头）、后面紧跟内容，前后各空一行
  s = s.replace(/(^|[。！？.!?：:）)`*\]])\s*(#{1,4})\s?(?=\S)/g, (_m, pre: string, hs: string) => `${pre}${pre ? "\n\n" : ""}${hs} `);
  // 标题那一行到哪结束：标题文字后面紧跟加粗的编号条目，就在条目前断开
  s = s.replace(/^(#{1,4} [^*\n]{1,40}?)(\*\*\d+[.、])/gm, "$1\n\n$2");
  s = s.replace(/(\n#{1,4} [^*\n]{1,40}?)(\*\*\d+[.、])/g, "$1\n\n$2");
  // 加粗的编号条目：前面是句末，就另起一段
  s = s.replace(/([。！？.!?])\s*(\*\*\d+[.、])/g, "$1\n\n$2");
  if (hasTable) {
    // 表格：行与行之间是「| 紧挨着 |」，拆成一行一行；表头前面空一行
    s = s.replace(/\|\|/g, "|\n|");
    s = s.replace(/([^\n|][^\n]*?)(\|[^\n|]*\|[^\n]*\n\|\s*:?-{3,})/g, (m, pre: string, rest: string) => (/^[\s\S]*\S/.test(pre) ? `${pre}\n\n${rest}` : m));
  }
  return s;
}
