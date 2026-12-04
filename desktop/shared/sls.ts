/**
 * 阿里云日志服务（SLS）：主进程和界面共用的类型与纯函数。
 * AccessKey 只在主进程里用，这里不碰任何密钥。
 */

/** 一条日志：字段都是字符串，__time__ 是秒级时间戳 */
export type SlsLog = Record<string, string>;

export interface SlsQueryReq {
  connId: string;
  /** 连接里没固定项目时必须给 */
  project?: string;
  logstore: string;
  /** 检索语句或 `检索 | 分析` 语句；空 = * */
  query?: string;
  /** 毫秒时间戳，[from, to) */
  from: number;
  to: number;
  /** 一次最多返回几条，1~100（分析语句里的 limit 不受这个限制） */
  line?: number;
  offset?: number;
  /** true = 最新的在前（默认） */
  reverse?: boolean;
}

export interface SlsQueryResult {
  ok: boolean;
  error?: string;
  logs: SlsLog[];
  /** 分析语句（带 |）时没有「命中总数」 */
  analytic: boolean;
  /** Complete = 结果完整；Incomplete = 还在算，再查一次 */
  progress: string;
  /** 本次扫描的行数 */
  processedRows?: number;
  elapsedMs: number;
}

export interface SlsLogstoresResult {
  ok: boolean;
  error?: string;
  logstores: string[];
}

export interface SlsProjectsResult {
  ok: boolean;
  error?: string;
  projects: string[];
}

export const SLS_MAX_LINE = 100;

const CONSOLE_RE = /console\.(?:aliyun|alibabacloud)\.com/i;

/** 控制台网址里能看出来的信息：地域、项目、日志库 */
export function parseSlsConsoleUrl(s: string): { region?: string; project?: string; logstore?: string } | null {
  if (!CONSOLE_RE.test(s)) return null;
  const region = /[?&]slsRegion=([a-z0-9-]+)/i.exec(s)?.[1];
  const m = /\/project\/([^/?#]+)(?:\/logsearch\/([^/?#]+))?/i.exec(s);
  return { region, project: m?.[1], logstore: m?.[2] };
}

/**
 * 访问域名宽松输入：`cn-hangzhou`、`cn-hangzhou.log.aliyuncs.com`、带 https:// 都认；
 * 返回主机名（不带协议和路径）。控制台网址返回空串。
 */
export function normalizeSlsEndpoint(raw: string): string {
  let s = raw.trim().replace(/^https?:\/\//i, "").replace(/[/?#].*$/, "").toLowerCase();
  if (!s || CONSOLE_RE.test(raw)) return "";
  if (/^[a-z]{2,}(?:-[a-z0-9]+)+$/.test(s)) s += ".log.aliyuncs.com";
  return s;
}

/** 校验连接里的 SLS 字段；返回错误文字，没问题返回空串 */
export function validateSlsFields(f: Record<string, string>): string {
  const ep = (f.endpoint ?? "").trim();
  const info = parseSlsConsoleUrl(ep);
  if (info) {
    const bits = [info.region && `地域 ${info.region}`, info.project && `项目 ${info.project}`, info.logstore && `日志库 ${info.logstore}`].filter(Boolean).join("、");
    return `这是控制台网址，不是 API 地址。${bits ? `从里面能看出：${bits}。` : ""}${info.region ? `「访问域名」请填 ${info.region}.log.aliyuncs.com（或只填 ${info.region}）` : "「访问域名」请填 地域.log.aliyuncs.com，例如 cn-hangzhou.log.aliyuncs.com"}`;
  }
  const host = normalizeSlsEndpoint(ep);
  if (!host || !/^[a-z0-9.-]+$/.test(host) || !host.includes(".")) return "访问域名不合法，例如 cn-hangzhou.log.aliyuncs.com（只填地域 cn-hangzhou 也行）";
  const project = (f.project ?? "").trim();
  if (project && !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(project)) return "项目名只能是小写字母、数字和短横线，3~63 个字符";
  const ls = (f.logstore ?? "").trim();
  if (ls && !/^[A-Za-z0-9._-]{1,63}$/.test(ls)) return "默认日志库名不合法";
  return "";
}

/** `检索 | 分析` 语句：带管道就是分析语句 */
export const isAnalyticQuery = (q: string): boolean => /\|/.test(q);

/** 毫秒 → `2026-12-03 18:20:11` 本地时间 */
export function fmtSlsTime(sec: number | string): string {
  const n = Number(sec);
  if (!Number.isFinite(n) || n <= 0) return String(sec ?? "");
  const d = new Date(n * 1000);
  const p = (x: number) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
