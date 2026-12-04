import crypto from "node:crypto";
import { SLS_MAX_LINE, isAnalyticQuery, normalizeSlsEndpoint, type SlsLog, type SlsLogstoresResult, type SlsProjectsResult, type SlsQueryReq, type SlsQueryResult } from "../shared/sls";

/**
 * 阿里云日志服务（SLS）的最小 REST 客户端：只读，只有「列日志库」和「查日志」两个接口。
 * 签名用 v1（HMAC-SHA1），不依赖阿里云 SDK。AccessKey 只在这里用，不出主进程。
 */

const TIMEOUT = 20000;

export interface SlsTarget {
  endpoint: string;
  project: string;
  accessKeyId: string;
  accessKeySecret: string;
}

export interface SlsDeps {
  fetchImpl?: typeof fetch;
  /** 测试里固定时间用 */
  now?: () => Date;
}

/** 请求体为空的 GET 的签名；params 的值按原文参与签名（发出去时才做 URL 编码） */
export function signSls(method: string, resource: string, params: Record<string, string>, headers: Record<string, string>, secret: string): string {
  const logHeaders = Object.keys(headers)
    .map(k => k.toLowerCase())
    .filter(k => k.startsWith("x-log-") || k.startsWith("x-acs-"))
    .sort()
    .map(k => `${k}:${headers[Object.keys(headers).find(x => x.toLowerCase() === k)!]}\n`)
    .join("");
  const query = Object.keys(params)
    .sort()
    .map(k => `${k}=${params[k]}`)
    .join("&");
  const canonical = query ? `${resource}?${query}` : resource;
  const toSign = [method, headers["Content-MD5"] ?? "", headers["Content-Type"] ?? "", headers.Date ?? "", `${logHeaders}${canonical}`].join("\n");
  return crypto.createHmac("sha1", secret).update(toSign, "utf8").digest("base64");
}

interface SlsResponse {
  status: number;
  headers: Headers;
  json: unknown;
  text: string;
}

async function slsGet(t: SlsTarget, resource: string, params: Record<string, string>, deps: SlsDeps = {}): Promise<SlsResponse> {
  const host = normalizeSlsEndpoint(t.endpoint);
  if (!host) throw new Error("访问域名不合法");
  const headers: Record<string, string> = {
    Date: (deps.now?.() ?? new Date()).toUTCString(),
    "Content-Type": "application/json",
    "x-log-apiversion": "0.6.0",
    "x-log-bodyrawsize": "0",
    "x-log-signaturemethod": "hmac-sha1",
  };
  const sig = signSls("GET", resource, params, headers, t.accessKeySecret);
  headers.Authorization = `LOG ${t.accessKeyId}:${sig}`;
  const qs = Object.keys(params)
    .map(k => `${encodeURIComponent(k)}=${encodeURIComponent(params[k])}`)
    .join("&");
  // 项目级接口走 项目.域名；列项目是账号级接口，直接走域名
  const url = `https://${t.project ? `${t.project}.` : ""}${host}${resource}${qs ? `?${qs}` : ""}`;
  const res = await (deps.fetchImpl ?? fetch)(url, { method: "GET", headers, signal: AbortSignal.timeout(TIMEOUT) });
  const text = await res.text();
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* 不是 JSON */
  }
  return { status: res.status, headers: res.headers, json, text };
}

/** 把 SLS 的错误码翻译成人话 */
export function slsError(r: { status: number; json: unknown; text: string }): string {
  const j = (r.json ?? {}) as { errorCode?: string; errorMessage?: string; error_code?: string; error_msg?: string };
  const code = j.errorCode ?? j.error_code ?? "";
  const msg = j.errorMessage ?? j.error_msg ?? "";
  switch (code) {
    case "Unauthorized":
    case "SignatureNotMatch":
      return "AccessKey 或 Secret 不对，或没有这个项目的权限";
    case "ProjectNotExist":
      return `项目不存在（${msg || "检查项目名和地域"}）`;
    case "LogStoreNotExist":
      return "日志库不存在";
    case "RequestTimeTooSkewed":
      return "本机时间和阿里云相差太大，请校准系统时间";
    case "ParameterInvalid":
    case "InvalidQuery":
    case "IndexConfigNotExist":
      return `查询语句有问题：${msg || code}`;
    case "ReadQuotaExceed":
    case "QuotaExceed":
      return "查询太频繁或超出配额，稍等一下再试";
    case "SLSInvalidTimeRange":
      return "时间范围不合法";
  }
  if (code || msg) return `${code ? `${code}：` : ""}${msg}`;
  return `HTTP ${r.status}${r.text ? `：${r.text.slice(0, 120)}` : ""}`;
}

function netError(e: unknown): string {
  const err = e as Error & { name?: string; cause?: NodeJS.ErrnoException };
  if (err.name === "TimeoutError" || err.name === "AbortError") return `请求超时（${TIMEOUT / 1000} 秒）`;
  const c = err.cause;
  if (c?.code === "ENOTFOUND") return "找不到这个域名，检查「访问域名」和项目名是否对应同一个地域";
  if (c?.code === "ECONNREFUSED" || c?.code === "ETIMEDOUT" || c?.code === "ECONNRESET") return `连不上阿里云（${c.code}）`;
  return err.message || String(e);
}

/** 列出这个地域下账号能看到的全部项目（账号级接口，需要 log:ListProject 权限） */
export async function listProjects(t: Omit<SlsTarget, "project">, deps?: SlsDeps): Promise<SlsProjectsResult> {
  try {
    const projects: string[] = [];
    for (let offset = 0; offset < 5000; ) {
      const r = await slsGet({ ...t, project: "" }, "/", { offset: String(offset), size: "500" }, deps);
      if (r.status !== 200) return { ok: false, error: r.status === 403 || /Unauthorized|Forbidden/i.test(r.text) ? `没有列出项目的权限（需要 log:ListProject）。请填上「项目」，或给这个 AccessKey 加权限。${slsError(r)}` : slsError(r), projects: [] };
      const j = r.json as { projects?: Array<{ projectName?: string }>; total?: number } | null;
      const page = (j?.projects ?? []).map(p => p.projectName ?? "").filter(Boolean);
      projects.push(...page);
      offset += page.length;
      if (!page.length || offset >= (j?.total ?? 0)) break;
    }
    return { ok: true, projects: [...new Set(projects)].sort() };
  } catch (e) {
    return { ok: false, error: netError(e), projects: [] };
  }
}

export async function listLogstores(t: SlsTarget, deps?: SlsDeps): Promise<SlsLogstoresResult> {
  try {
    const r = await slsGet(t, "/logstores", { offset: "0", size: "500" }, deps);
    if (r.status !== 200) return { ok: false, error: slsError(r), logstores: [] };
    const ls = (r.json as { logstores?: string[] } | null)?.logstores;
    return { ok: true, logstores: Array.isArray(ls) ? [...ls].sort() : [] };
  } catch (e) {
    return { ok: false, error: netError(e), logstores: [] };
  }
}

export async function getLogs(t: SlsTarget, req: Pick<SlsQueryReq, "logstore" | "query" | "from" | "to" | "line" | "offset" | "reverse">, deps?: SlsDeps): Promise<SlsQueryResult> {
  const t0 = Date.now();
  const query = (req.query ?? "").trim() || "*";
  const analytic = isAnalyticQuery(query);
  const from = Math.floor(req.from / 1000);
  const to = Math.max(from + 1, Math.ceil(req.to / 1000));
  const params: Record<string, string> = {
    type: "log",
    from: String(from),
    to: String(to),
    query,
    line: String(Math.min(SLS_MAX_LINE, Math.max(1, Math.floor(req.line ?? 50)))),
    offset: String(Math.max(0, Math.floor(req.offset ?? 0))),
    reverse: req.reverse === false ? "false" : "true",
  };
  const empty = { logs: [] as SlsLog[], analytic, progress: "", elapsedMs: 0 };
  try {
    const r = await slsGet(t, `/logstores/${encodeURIComponent(req.logstore)}`, params, deps);
    const elapsedMs = Date.now() - t0;
    if (r.status !== 200) return { ...empty, ok: false, error: slsError(r), elapsedMs };
    const arr = Array.isArray(r.json) ? (r.json as Array<Record<string, unknown>>) : [];
    const logs: SlsLog[] = arr.map(o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)])));
    const rows = Number(r.headers.get("x-log-processed-rows"));
    return { ok: true, logs, analytic, progress: r.headers.get("x-log-progress") ?? "Complete", processedRows: Number.isFinite(rows) && r.headers.has("x-log-processed-rows") ? rows : undefined, elapsedMs };
  } catch (e) {
    return { ...empty, ok: false, error: netError(e), elapsedMs: Date.now() - t0 };
  }
}

/** 测试连接：列日志库（顺便验证 AccessKey、项目、域名都对） */
export async function testSls(f: Record<string, string>, sec: Record<string, string>, deps?: SlsDeps) {
  const t0 = Date.now();
  const t: SlsTarget = { endpoint: f.endpoint, project: (f.project ?? "").trim(), accessKeyId: f.accessKeyId ?? "", accessKeySecret: sec.accessKeySecret ?? "" };
  if (!t.project) {
    const p = await listProjects(t, deps);
    const pms = Date.now() - t0;
    if (!p.ok) return { ok: false, ms: pms, message: p.error ?? "连接失败" };
    return { ok: true, ms: pms, message: `连接成功，这个地域下能看到 ${p.projects.length} 个项目`, detail: p.projects.slice(0, 6).join("、") + (p.projects.length > 6 ? "…" : "") };
  }
  const r = await listLogstores(t, deps);
  const ms = Date.now() - t0;
  if (!r.ok) return { ok: false, ms, message: r.error ?? "连接失败" };
  const dflt = f.logstore?.trim();
  if (dflt && r.logstores.length && !r.logstores.includes(dflt)) return { ok: false, ms, message: `连上了，但项目里没有日志库「${dflt}」`, detail: `现有：${r.logstores.slice(0, 8).join("、")}${r.logstores.length > 8 ? "…" : ""}` };
  return { ok: true, ms, message: `连接成功，项目里有 ${r.logstores.length} 个日志库`, detail: r.logstores.slice(0, 6).join("、") + (r.logstores.length > 6 ? "…" : "") };
}
