/**
 * 把「换行全丢了」的 Markdown 尽量还原成原来的样子。
 *
 * 为什么需要：外部 Agent 的回复是一小段一小段流过来的，旧版本会把只有换行的片段丢掉，
 * 已经存下来的历史回复里，标题、列表、表格就挤在了一行（`##` 和 `**` 原样露出来，表格变成一串 `||`）。
 * 新版本已经不再丢了，但历史里的那些修不回来，这里在显示时按「几乎不会误伤」的几种特征补回换行。
 *
 * 长段普通文字如果一个换行都没有，也按句号 / 接口 / 编号拆开，避免一整坨看着费劲。
 */

import { collapseRepeatedReply } from "../../../../src/models/stream-merge";

const MIN_LEN = 120;
/** 没有标题/表格痕迹的长段，超过这么多字就按句子和接口拆开 */
const WRAP_LEN = 72;

export function repairFlatMarkdown(text: string): string {
  let s = text;
  if (s.length >= MIN_LEN && !s.includes("\n")) {
    const hasTable = /\|\s*:?-{3,}:?\s*\|/.test(s);
    const hasHeading = /(^|[。！？.!?：:）)`*\]])\s*#{1,4}\s?\S/.test(s);
    const hasBoldItem = /[。！？.!?]\s*\*\*\d+[.、]/.test(s);
    if (hasTable || hasHeading || hasBoldItem) {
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
    }
  }
  return wrapLongLines(s);
}

/** 显示用：先去掉整段重复，再补回换行 */
export function tidyReply(text: string): string {
  return repairFlatMarkdown(collapseRepeatedReply(text));
}

/** 很长又缺少换行的一行，按句子、编号、接口拆开 */
function wrapLongLines(text: string): string {
  return text
    .split("\n")
    .map(line => (line.length >= WRAP_LEN || /(?:GET|POST|PUT|PATCH|DELETE)\s+\/|全流程|方案设计|图里/.test(line) ? wrapFlatProse(line) : line))
    .join("\n");
}

function wrapFlatProse(line: string): string {
  let s = line;
  // 接口调用单独成段，方便对照场景
  s = s.replace(/([^\n])\s*((?:GET|POST|PUT|PATCH|DELETE)\s+\/\S+)/g, "$1\n\n$2");
  // 普通编号条目（避开 1.2 这种版本号）
  s = s.replace(/([。！？；])\s*(\d+[\.、](?!\d)\s*\S)/g, "$1\n\n$2");
  // 句末另起一段
  s = s.replace(/([。！？；])(?=[^\s」』）)\n])/g, "$1\n\n");
  // 场景 / 功能切换：图、方案设计另起一段；不拆「校验并入创建」这种词中间
  s = s.replace(/([^\n]{12,}?)([，,]\s*)((?:但\s*)?(?:\d+\.\d+\s*)?(?:图里|接口图))/g, "$1$2\n\n$3");
  s = s.replace(/([^\n]{12,}?)(\s+)(方案设计|全流程主线)/g, "$1\n\n$3");
  return s.replace(/\n{3,}/g, "\n\n");
}
