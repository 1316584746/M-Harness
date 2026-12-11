/** 数据表格里编辑日期 / 时间字段：解析、格式化、月历（纯函数，不碰界面） */

export type DtKind = "date" | "time" | "datetime";

/** 字段类型 → 要弹哪种选择器；不是日期时间类的（year、interval、文本……）返回 undefined */
export function dtKind(type: string): DtKind | undefined {
  const s = type.toLowerCase().trim();
  if (/interval/.test(s)) return undefined;
  if (/timestamp|datetime/.test(s)) return "datetime";
  if (/^date$/.test(s)) return "date";
  if (/^time/.test(s)) return "time";
  return undefined;
}

export interface Dt {
  y: number;
  mo: number; // 1-12
  d: number;
  h: number;
  mi: number;
  s: number;
  /** 小数秒（含点，如 ".184"），原样保留 */
  frac: string;
  /** 时区之类的尾巴（如 "+08"、"Z"），原样保留 */
  tail: string;
}

const p2 = (n: number) => String(n).padStart(2, "0");
const p4 = (n: number) => String(n).padStart(4, "0");

export const daysIn = (y: number, mo: number) => new Date(y, mo, 0).getDate();

/** 解析输入框里的文本；认不出来返回 undefined */
export function parseDt(text: string, kind: DtKind): Dt | undefined {
  const t = text.trim();
  const base: Dt = { y: 1970, mo: 1, d: 1, h: 0, mi: 0, s: 0, frac: "", tail: "" };
  if (kind === "time") {
    const m = /^(\d{1,2}):(\d{2})(?::(\d{2})(\.\d+)?)?\s*(.*)$/.exec(t);
    if (!m) return undefined;
    const h = Number(m[1]);
    const mi = Number(m[2]);
    const s = Number(m[3] ?? 0);
    if (h > 23 || mi > 59 || s > 59) return undefined;
    return { ...base, h, mi, s, frac: m[4] ?? "", tail: m[5] ?? "" };
  }
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T]+(\d{1,2}):(\d{2})(?::(\d{2})(\.\d+)?)?)?\s*(.*)$/.exec(t);
  if (!m) return undefined;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > daysIn(y, mo)) return undefined;
  const h = Number(m[4] ?? 0);
  const mi = Number(m[5] ?? 0);
  const s = Number(m[6] ?? 0);
  if (h > 23 || mi > 59 || s > 59) return undefined;
  return { y, mo, d, h, mi, s, frac: m[7] ?? "", tail: kind === "date" ? "" : (m[8] ?? "") };
}

export function formatDt(v: Dt, kind: DtKind): string {
  const date = `${p4(v.y)}-${p2(v.mo)}-${p2(v.d)}`;
  const time = `${p2(v.h)}:${p2(v.mi)}:${p2(v.s)}${v.frac}`;
  if (kind === "date") return date;
  if (kind === "time") return `${time}${v.tail ? ` ${v.tail}` : ""}`.trim();
  return `${date} ${time}${v.tail ? ` ${v.tail}` : ""}`.trim();
}

/** 现在的本地时间（没有小数秒） */
export function nowDt(now: Date = new Date()): Dt {
  return { y: now.getFullYear(), mo: now.getMonth() + 1, d: now.getDate(), h: now.getHours(), mi: now.getMinutes(), s: now.getSeconds(), frac: "", tail: "" };
}

/** 月历：6 行 × 7 列，周一在前；不在这个月里的格子 inMonth=false */
export function monthGrid(y: number, mo: number): Array<{ y: number; mo: number; d: number; inMonth: boolean }> {
  const first = new Date(y, mo - 1, 1);
  const lead = (first.getDay() + 6) % 7; // 周一 = 0
  const out: Array<{ y: number; mo: number; d: number; inMonth: boolean }> = [];
  for (let i = 0; i < 42; i++) {
    const dt = new Date(y, mo - 1, 1 - lead + i);
    out.push({ y: dt.getFullYear(), mo: dt.getMonth() + 1, d: dt.getDate(), inMonth: dt.getMonth() === mo - 1 });
  }
  return out;
}

/** 翻月：delta 个月后的 年 / 月 */
export function shiftMonth(y: number, mo: number, delta: number): { y: number; mo: number } {
  const n = y * 12 + (mo - 1) + delta;
  return { y: Math.floor(n / 12), mo: (n % 12) + 1 };
}
