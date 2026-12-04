import { z } from "zod";
import type { Tool } from "../../src/core/types";
import type { Connection } from "../shared/connections";
import { SLS_MAX_LINE, fmtSlsTime, type SlsLogstoresResult, type SlsProjectsResult, type SlsLog, type SlsQueryReq, type SlsQueryResult } from "../shared/sls";
import { getLogs, listLogstores, listProjects, type SlsDeps, type SlsTarget } from "./sls";

/** 连接存储里和日志查询有关的那一小部分（测试里可以直接传假的） */
export interface SlsConnSource {
  list(): Connection[];
  get(id: string): Connection | undefined;
  secretsOf(id: string): Record<string, string>;
}

const SLS_PROJECT_RE = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;
const MAX_OUT = 24_000;
const MAX_VALUE = 1_500;
/** 默认查最近 8 小时；没指定时间又没查到，依次放大到 24 小时、3 天、7 天 */
const DEFAULT_MINUTES = 480;
const EXPAND_MINUTES = [1440, 4320, 10080];

function spanLabel(ms: number): string {
  const h = Math.round(ms / 3_600_000);
  return h >= 48 && h % 24 === 0 ? `${h / 24} 天` : `${h} 小时`;
}

const MAX_RANGE_MS = 31 * 24 * 3600 * 1000;

/** AI 看日志用不到的内部字段 */
const HIDDEN = (k: string) => k.startsWith("__tag__:") || k === "__source__" || k === "__pack_meta__" || k === "__topic__" || k === "__time__" || k === "__time_ns_part__";

export class SlsService {
  constructor(
    private readonly store: () => SlsConnSource,
    private readonly deps: SlsDeps = {},
  ) {}

  /** 已启用的 SLS 连接 */
  connections(): Connection[] {
    return this.store()
      .list()
      .filter(c => c.kind === "sls" && c.enabled);
  }

  /** project：连接里固定了项目就只能用它；没固定时用传进来的 */
  private target(id: string, project?: string, needProject = true): { conn: Connection; target: SlsTarget } | string {
    const conn = this.store().get(id);
    if (!conn || conn.kind !== "sls") return "这个日志连接不存在了";
    const sec = this.store().secretsOf(id);
    if (!sec.accessKeySecret) return "这个连接还没有设置 AccessKey Secret";
    const proj = (conn.fields.project ?? "").trim() || (project ?? "").trim();
    if (needProject && !proj) return "这个连接没有固定项目，请先选择 / 指定项目";
    // 项目名会拼进请求域名：来自界面 / AI 的值必须是合法的项目名，防止拼出别的主机
    if (proj && !SLS_PROJECT_RE.test(proj)) return `项目名不合法：${proj.slice(0, 40)}`;
    return { conn, target: { endpoint: conn.fields.endpoint ?? "", project: proj, accessKeyId: conn.fields.accessKeyId ?? "", accessKeySecret: sec.accessKeySecret } };
  }

  async projects(connId: string): Promise<SlsProjectsResult> {
    const t = this.target(connId, undefined, false);
    if (typeof t === "string") return { ok: false, error: t, projects: [] };
    if (t.target.project) return { ok: true, projects: [t.target.project] };
    return listProjects(t.target, this.deps);
  }

  async logstores(connId: string, project?: string): Promise<SlsLogstoresResult> {
    const t = this.target(connId, project);
    if (typeof t === "string") return { ok: false, error: t, logstores: [] };
    return listLogstores(t.target, this.deps);
  }

  async query(req: SlsQueryReq): Promise<SlsQueryResult> {
    const t = this.target(req.connId, req.project);
    const bad = (error: string): SlsQueryResult => ({ ok: false, error, logs: [], analytic: false, progress: "", elapsedMs: 0 });
    if (typeof t === "string") return bad(t);
    const logstore = (req.logstore || (t.conn.fields.project ? t.conn.fields.logstore : "") || "").trim();
    if (!logstore) return bad("请选择日志库");
    if (!Number.isFinite(req.from) || !Number.isFinite(req.to) || req.to <= req.from) return bad("时间范围不对：结束时间要晚于开始时间");
    if (req.to - req.from > MAX_RANGE_MS) return bad("时间范围太大，一次最多查 31 天");
    return getLogs(t.target, { ...req, logstore }, this.deps);
  }

  /** 按名字 / id / 环境找一个连接；找不到或不唯一，返回要告诉 AI 的话 */
  resolve(ref?: string): Connection | string {
    const all = this.connections();
    if (!all.length) return "还没有配置日志（SLS）连接。请用户到「设置 → 连接 → 日志 SLS」里添加。";
    const label = (c: Connection) => `${c.name}（${c.env}）`;
    const key = (ref ?? "").trim();
    if (!key) return all.length === 1 ? all[0] : `有多个日志连接，请用 connection 指定：${all.map(label).join("、")}`;
    const exact = all.filter(c => c.id === key || c.name === key);
    if (exact.length === 1) return exact[0];
    const byEnv = all.filter(c => c.env === key);
    if (byEnv.length === 1) return byEnv[0];
    const fuzzy = all.filter(c => c.name.includes(key) || `${c.name}${c.env}`.includes(key));
    if (fuzzy.length === 1) return fuzzy[0];
    return `「${key}」${exact.length + byEnv.length + fuzzy.length ? "对应多个连接" : "没有对应的连接"}，可选：${all.map(label).join("、")}`;
  }

  /** 给 AI 的只读工具：没有启用的 SLS 连接时不提供（不占上下文） */
  tools(): Tool[] {
    const conns = this.connections();
    if (!conns.length) return [];
    const list = conns.map(c => `${c.name}（${c.env}，${c.fields.project ? `项目 ${c.fields.project}${c.fields.logstore ? `，默认日志库 ${c.fields.logstore}` : ""}` : "未固定项目，用 project 参数指定，不知道项目名先调 sls_projects"}）`).join("；");
    const connArg = z.string().optional().describe(`日志连接的名称或环境${conns.length === 1 ? "（只有一个时可省略）" : ""}`);
    const projectArg = z.string().optional().describe("项目名；连接里没固定项目时必填");
    const projects: Tool = {
      name: "sls_projects",
      description: `列出阿里云日志服务（SLS）连接下可用的项目。连接没固定项目、不知道项目名时先调这个。可用连接：${list}`,
      risk: "read",
      schema: z.object({ connection: connArg }),
      run: async a => {
        const c = this.resolve(a.connection);
        if (typeof c === "string") return c;
        const r = await this.projects(c.id);
        if (!r.ok) return `查询失败：${r.error}`;
        return `${c.name} 的项目（${r.projects.length} 个）：\n${r.projects.join("\n")}`;
      },
    };
    const logstores: Tool = {
      name: "sls_logstores",
      description: `列出阿里云日志服务（SLS）某个项目里的日志库。查日志前不知道日志库名时先调这个。可用连接：${list}`,
      risk: "read",
      schema: z.object({ connection: connArg, project: projectArg }),
      run: async a => {
        const c = this.resolve(a.connection);
        if (typeof c === "string") return c;
        const r = await this.logstores(c.id, a.project);
        if (!r.ok) return `查询失败：${r.error}`;
        return `${c.name} 的日志库（${r.logstores.length} 个）：\n${r.logstores.join("\n")}`;
      },
    };
    const logs: Tool = {
      name: "sls_query",
      description: `查询阿里云日志服务（SLS）的日志，只读。query 写 SLS 检索语句（如 \`ERROR and traceId:abc123\`、\`"订单创建失败"\`），也可以 \`检索 | 分析\`（如 \`* | select status, count(*) c group by status order by c desc limit 20\`）。时间范围用 minutes（最近 N 分钟）或 from/to（如 2026-12-03 10:00:00）；都不给时默认最近 8 小时，没查到会自动依次放大到 24 小时、3 天、7 天（结果里会说明实际查了多久）；用户指定了时间就按指定的查、不放大。结果最新的在前，每次最多 ${SLS_MAX_LINE} 条，更多用 offset 翻页。先小范围、带条件查，别一上来拉全量。可用连接：${list}`,
      risk: "read",
      schema: z.object({
        connection: connArg,
        project: projectArg,
        logstore: z.string().optional().describe("日志库；省略用连接里的默认日志库"),
        query: z.string().default("*").describe("检索语句或 检索|分析 语句"),
        minutes: z.number().min(1).max(10080).optional().describe("最近多少分钟（最多 7 天）；用户明确说了时间范围才填，不填走默认 8 小时 + 自动放大"),
        from: z.string().optional().describe("开始时间，如 2026-12-03 10:00:00（本机时间）或 ISO 格式"),
        to: z.string().optional().describe("结束时间，默认现在"),
        line: z.number().int().min(1).max(SLS_MAX_LINE).default(30).describe("返回条数"),
        offset: z.number().int().min(0).default(0).describe("翻页偏移"),
        reverse: z.boolean().default(true).describe("true = 最新的在前"),
      }),
      run: async a => {
        const c = this.resolve(a.connection);
        if (typeof c === "string") return c;
        const now = Date.now();
        const to = a.to ? parseTime(a.to) : now;
        const from = a.from ? parseTime(a.from) : (to ?? now) - (a.minutes ?? DEFAULT_MINUTES) * 60_000;
        if (from === undefined || to === undefined) return "时间格式不对，请用 2026-12-03 10:00:00 这样的格式";
        if (!c.fields.project?.trim() && !a.project?.trim()) {
          const ps = await this.projects(c.id);
          return `这个连接没固定项目，请用 project 指定。${ps.ok ? `可选项目：${ps.projects.join("、")}` : ps.error}`;
        }
        const logstore = (a.logstore || (c.fields.project ? c.fields.logstore : "") || "").trim();
        if (!logstore) {
          const ls = await this.logstores(c.id, a.project);
          return `没指定日志库，连接里也没有默认的。${ls.ok ? `这个项目有：${ls.logstores.join("、")}` : ls.error}`;
        }
        const one = (f: number) => this.query({ connId: c.id, project: a.project, logstore, query: a.query, from: f, to, line: a.line, offset: a.offset, reverse: a.reverse });
        const fmt = (r: SlsQueryResult, f: number) => formatForAi(r, { conn: c, project: a.project, logstore, query: a.query, from: f, to, offset: a.offset, line: a.line });
        // 用户 / AI 没指定时间：从默认窗口起，没查到就逐级放大，直到有结果或到上限
        const auto = !a.minutes && !a.from && !a.to && a.offset === 0;
        if (!auto) return fmt(await one(from), from);
        const tried: string[] = [];
        let r = await one(from);
        let f = from;
        for (const m of EXPAND_MINUTES) {
          if (!r.ok || r.logs.length) break;
          tried.push(spanLabel(to - f));
          f = to - m * 60_000;
          r = await one(f);
        }
        const note = tried.length && r.ok && r.logs.length ? `（最近 ${tried.join("、")}内没有结果，已自动扩大到 ${spanLabel(to - f)}）\n` : tried.length && r.ok ? `（已依次查过最近 ${[...tried, spanLabel(to - f)].join("、")}，都没有结果）\n` : "";
        return note + fmt(r, f);
      },
    };
    return [...(conns.some(c => !c.fields.project?.trim()) ? [projects] : []), logstores, logs];
  }
}

function parseTime(s: string): number | undefined {
  const t = s.trim();
  if (/^\d{13}$/.test(t)) return Number(t);
  if (/^\d{10}$/.test(t)) return Number(t) * 1000;
  const d = new Date(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(t) ? t.replace(" ", "T") : t);
  return Number.isNaN(d.getTime()) ? undefined : d.getTime();
}

function clip(v: string): string {
  return v.length > MAX_VALUE ? `${v.slice(0, MAX_VALUE)}…（共 ${v.length} 字，已截断）` : v;
}

/** 一条日志变成一行：`[时间] k=v k=v`；多行内容（堆栈）保留换行，缩进对齐 */
function oneLog(l: SlsLog, analytic: boolean): string {
  const pairs = Object.entries(l)
    .filter(([k]) => (analytic ? k !== "__source__" && k !== "__time__" : !HIDDEN(k)))
    .map(([k, v]) => `${k}=${clip(v)}`);
  const head = !analytic && l.__time__ ? `[${fmtSlsTime(l.__time__)}] ` : "";
  return head + pairs.join(" ");
}

export function formatForAi(r: SlsQueryResult, o: { conn: Connection; project?: string; logstore: string; query: string; from: number; to: number; offset: number; line: number }): string {
  if (!r.ok) return `查询失败：${r.error}`;
  const q = o.query?.trim() || "*";
  const head = `${o.conn.name}（${o.conn.env}）/ ${o.project || o.conn.fields.project ? `${o.conn.fields.project || o.project} / ` : ""}${o.logstore}，${fmtSlsTime(o.from / 1000)} ~ ${fmtSlsTime(o.to / 1000)}，语句：${q}`;
  if (!r.logs.length) return `${head}\n没有查到日志${r.progress === "Incomplete" ? "（结果还不完整，可以再查一次）" : "。可以放宽时间范围或检查语句 / 字段名（SLS 只能按建了索引的字段检索）"}`;
  const lines: string[] = [];
  let used = 0;
  let cut = 0;
  for (const l of r.logs) {
    const s = oneLog(l, r.analytic);
    if (used + s.length > MAX_OUT) {
      cut++;
      continue;
    }
    used += s.length + 1;
    lines.push(s);
  }
  const more = !r.analytic && r.logs.length >= o.line ? `；可能还有更多，用 offset=${o.offset + r.logs.length} 翻页` : "";
  return [`${head}`, `返回 ${r.logs.length} 条${r.progress === "Incomplete" ? "（结果不完整，可以再查一次）" : ""}${more}${cut ? `；因输出太长省略了最后 ${cut} 条，请缩小范围或加条件` : ""}`, "", ...lines].join("\n");
}