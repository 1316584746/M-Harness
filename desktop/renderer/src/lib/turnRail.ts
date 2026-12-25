/** 只用到对话轮次的这几个字段（chatStore 的 Turn 满足它；单独定义是为了纯函数能脱离界面代码测试） */
export interface RailTurn {
  id: string;
  role: "user" | "assistant";
  text: string;
  status?: string;
  /** 系统自动发送的轮次（补答等）：不算用户提问，不进时间线 */
  auto?: boolean;
  /** 这一轮开始运行的时间（时间线面板显示提问时间用） */
  startedAt?: number;
  /** 每个事件到达的时间（和 events 一一对应） */
  times?: number[];
}

export interface RailItem {
  id: string;
  /** 用户这一问（摘要，悬停卡用） */
  ask: string;
  /** 用户这一问的较完整文本（展开的时间线面板用，CSS 再截行） */
  text: string;
  /** AI 的回答摘要 */
  reply: string;
  /** 这一问的时间（毫秒）；没有记录到时间时为 0 */
  at: number;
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
    out.push({
      id: t.id,
      ask: plainSnippet(t.text, 48) || "（图片）",
      text: plainSnippet(t.text, 240) || "（图片）",
      reply: a ? plainSnippet(a.text || "", 90) || (a.status === "running" ? "回答中…" : "") : "",
      at: t.startedAt ?? a?.startedAt ?? a?.times?.[0] ?? t.times?.[0] ?? 0,
    });
  }
  return out;
}

/** 当前看到哪一问：最后一个顶部已经滚过（或贴近）视口顶部的提问 */
export function activeIndex(tops: number[], viewTop: number, slack = 80): number {
  let idx = 0;
  for (let i = 0; i < tops.length; i++) if (tops[i]! <= viewTop + slack) idx = i;
  return idx;
}

const dayStart = (t: number): number => {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

/** 时间线分组头：今天 / 昨天 / M月d日；没有时间记录返回空（渲染时不显示分组头） */
export function fmtDayLabel(at: number, now = Date.now()): string {
  if (!at) return "";
  const diff = Math.round((dayStart(now) - dayStart(at)) / 86400000);
  if (diff === 0) return "今天";
  if (diff === 1) return "昨天";
  const d = new Date(at);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

/** HH:MM（面板行内的时间列）；没有时间的轮次显示占位，不留空列 */
export function fmtClock(at: number): string {
  if (!at) return "--:--";
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export interface RailGroup {
  label: string;
  rows: Array<{ item: RailItem; idx: number }>;
}

/** 按天分组（保持原顺序）：同一天的连续条目一组；没时间记录的条目归 label 为空的一组 */
export function groupRailItems(items: RailItem[], now = Date.now()): RailGroup[] {
  const out: Array<RailGroup & { key: string }> = [];
  items.forEach((item, idx) => {
    const key = item.at ? String(dayStart(item.at)) : "";
    const last = out[out.length - 1];
    if (last && last.key === key) last.rows.push({ item, idx });
    else out.push({ key, label: item.at ? fmtDayLabel(item.at, now) : "", rows: [{ item, idx }] });
  });
  return out.map(({ label, rows }) => ({ label, rows }));
}