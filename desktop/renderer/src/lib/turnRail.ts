/** 只用到对话轮次的这几个字段（chatStore 的 Turn 满足它；单独定义是为了纯函数能脱离界面代码测试） */
export interface RailTurn {
  id: string;
  role: "user" | "assistant";
  text: string;
  status?: string;
  /** 系统自动发送的轮次（补答等）：不算用户提问，不进时间线 */
  auto?: boolean;
}

export interface RailItem {
  id: string;
  /** 用户这一问 */
  ask: string;
  /** AI 的回答摘要 */
  reply: string;
}

/** 回答去掉 markdown 记号后截一小段，给悬停卡片用 */
export function plainSnippet(md: string, max = 90): string {
  // 流式输出时每个字都会重算一遍所有轮次的摘要：只看开头一段，免得很长的回答把界面拖慢
  const s = md
    .slice(0, 6000)
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[#>*_~|-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return s.length > max ? s.slice(0, max) + "…" : s;
}

/**
 * 旧版自动补答没有 auto 标记、直接以用户消息存下来的：按当时的原句认出来，显示上不挂用户名、不进时间线。
 * 新的补答轮都带 auto 标记，走 Turn.auto。
 */
const LEGACY_AUTO_PREFIXES = ["（系统自动追问）", "刚才那条光同步产物了，你的问题还没在对话里回答，这条补上"];
export function isAutoTurnText(text: string): boolean {
  return LEGACY_AUTO_PREFIXES.some(p => text.startsWith(p));
}

/** 每个用户提问一个条目：问题 + 紧跟着的回答摘要 */
export function railItems(turns: RailTurn[]): RailItem[] {
  const out: RailItem[] = [];
  for (let i = 0; i < turns.length; i++) {
    const t = turns[i]!;
    if (t.role !== "user" || t.auto || isAutoTurnText(t.text)) continue;
    const a = turns[i + 1]?.role === "assistant" ? turns[i + 1]! : undefined;
    out.push({ id: t.id, ask: plainSnippet(t.text, 48) || "（图片）", reply: a ? plainSnippet(a.text || "", 90) || (a.status === "running" ? "回答中…" : "") : "" });
  }
  return out;
}

/**
 * 问数超过多少就把导航收起来：一问一根铺满整高，超过这个数每根只剩几像素高
 * （悬停点不准、短线糊成一段），改成只留首尾锚点 + 展开按钮，点开是全量列表——
 * 和飞书文档 / Notion 右侧大纲点一个路子：平时收成几个点，悬停 / 点击展开成目录。
 */
export const RAIL_COLLAPSE_AT = 24;

export function shouldCollapseRail(n: number): boolean {
  return n > RAIL_COLLAPSE_AT;
}

/** 当前看到哪一问：最后一个顶部已经滚过（或贴近）视口顶部的提问 */
export function activeIndex(tops: number[], viewTop: number, slack = 80): number {
  let idx = 0;
  for (let i = 0; i < tops.length; i++) if (tops[i]! <= viewTop + slack) idx = i;
  return idx;
}