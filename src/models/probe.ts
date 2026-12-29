import { checkAgyLogin, checkCliCommand } from "./cli-check";
import { isOpenCodeGo, normalizeEndpoint } from "./endpoint";
import { ANTIGRAVITY_MODELS, DEFAULT_ANTIGRAVITY_ACP_COMMAND } from "./google-antigravity";
import { pricingForModels, type ModelPriceTag } from "./model-pricing";

/** 探测 API Key：校验有效性、拉取可用模型列表、尽可能取回 Key 所属账号信息。 */

export interface KeyUser {
  /** 账号姓名 */
  name?: string;
  email?: string;
  /** Key 的名称 */
  keyName?: string;
  /** ISO 时间 */
  createdAt?: string;
  /** 其它说明（如余额、"Key 有效"） */
  note?: string;
}

export interface ProbeRequest {
  type?: string;
  baseURL?: string;
  apiKey?: string;
  /** Google Antigravity ACP：可执行文件路径（agy）；不填用默认命令名 */
  command?: string;
  /** 只要模型列表：不查账号信息 / 余额（对话框里的模型选择用，少一次网络往返） */
  skipUser?: boolean;
}

export interface ProbeResult {
  ok: boolean;
  models?: string[];
  /** 模型 id → 展示名（有的服务商才提供） */
  labels?: Record<string, string>;
  /** 模型 id → 免费 / 收费 标记（Google 按官方定价页 Free Tier；其它只认模型名里带 free 的） */
  pricing?: Record<string, ModelPriceTag>;
  user?: KeyUser;
  /** ACP 类（Antigravity）实测的 CLI 登录态；未检测时不带 */
  loggedIn?: boolean;
  error?: string;
}

const TIMEOUT_MS = 12_000;

export async function probeKey(req: ProbeRequest): Promise<ProbeResult> {
  if (req.type === "cursor-sdk") return probeCursor(req.apiKey ?? "", !!req.skipUser);
  let r: ProbeResult;
  if (req.type === "google-antigravity") r = await probeAntigravity(req);
  else if (req.type === "anthropic" || req.type === "openai-compat") r = await probeHttp(req);
  else return { ok: false, error: "该类型不支持获取模型列表" };
  // 统一挂上免费 / 收费标记（各分支也可以自己给）
  if (r.ok && r.models?.length && !r.pricing) r.pricing = pricingForModels(req.type, r.models);
  return r;
}

/**
 * Google Antigravity（ACP）：检查本机 `agy` 是否可启动，模型列表用官方固定 6 个。
 * 不需要 API Key；凭据来自 `agy` CLI 登录态。
 */
async function probeAntigravity(raw: ProbeRequest): Promise<ProbeResult> {
  const command = (raw.command ?? "").trim() || DEFAULT_ANTIGRAVITY_ACP_COMMAND;
  const cli = await checkCliCommand(command);
  if (!cli.ok) return { ok: false, error: cli.error ?? `找不到 ${command}` };
  const models = [...ANTIGRAVITY_MODELS];
  const loggedIn = await checkAgyLogin(command);
  const loginNote = loggedIn ? "已登录" : "未登录，请点「账号登录」或在终端运行 agy login";
  return {
    ok: true,
    models,
    pricing: pricingForModels("google-antigravity", models),
    loggedIn,
    user: raw.skipUser ? undefined : { note: `已找到 ${command}${cli.detail ? `（${cli.detail}）` : ""}；${loginNote}` },
  };
}

async function probeCursor(apiKey: string, skipUser = false): Promise<ProbeResult> {
  if (!apiKey) return { ok: false, error: "请先填写 API Key" };
  const pkg = "@cursor/sdk";
  let mod: any;
  try {
    mod = await import(/* @vite-ignore */ pkg);
  } catch (e: any) {
    return { ok: false, error: `无法加载 @cursor/sdk：${e?.message ?? e}` };
  }
  const Cursor = mod.Cursor ?? mod.default?.Cursor;
  if (!Cursor?.me || !Cursor?.models?.list) return { ok: false, error: "当前 @cursor/sdk 版本不支持查询账号/模型" };
  const withTimeout = <T>(p: Promise<T>): Promise<T> =>
    Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error("请求超时")), TIMEOUT_MS * 2))]);
  /** 短暂网络错误（抖动、超时、连接重置）值得重试一次：校验是点「刷新」才触发的，多等一秒没关系；Key 无效这类确定性错误不重试 */
  const transient = (msg: string) => /network|fetch failed|请求超时|超时|timeout|timed out|socket|econn|etimedout|eai_again|reset/i.test(msg);
  /**
   * 账号信息和模型列表解耦：模型列表拿到了就说明 Key 有效，账号信息那次失败只降级提示，不整块报红。
   * （实测出现过 me 或 list 单条网络抖动，把整张卡片误报成 Key 校验失败。）
   */
  const callBoth = async () => {
    const settled = await withTimeout(Promise.allSettled([skipUser ? Promise.resolve(undefined) : Cursor.me({ apiKey }), Cursor.models.list({ apiKey })]));
    const listRes = settled[1]!;
    if (listRes.status === "rejected") throw listRes.reason;
    const meRes = settled[0]!;
    return { me: meRes.status === "fulfilled" ? meRes.value : undefined, meFailed: meRes.status === "rejected" && !skipUser, list: listRes.value };
  };
  let lastErr: any;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const { me, meFailed, list } = await callBoth();
      const labels: Record<string, string> = {};
      const ids: string[] = [];
      for (const m of list ?? []) {
        if (!m?.id) continue;
        ids.push(m.id);
        if (m.displayName && m.displayName !== m.id) labels[m.id] = m.displayName;
      }
      return {
        ok: true,
        models: [...new Set(ids)],
        labels,
        user: skipUser ? undefined : {
          name: [me?.userFirstName, me?.userLastName].filter(Boolean).join(" ") || undefined,
          email: me?.userEmail || undefined,
          keyName: me?.apiKeyName || undefined,
          createdAt: me?.createdAt || undefined,
          note: meFailed ? "Key 有效（账号信息暂时没查到，点「刷新」可再看）" : me?.userEmail || me?.userFirstName ? undefined : "团队 / 服务账号 Key（未绑定个人用户）",
        },
      };
    } catch (e: any) {
      lastErr = e;
      if (attempt === 1 || !transient(e?.message ?? String(e))) break;
      await new Promise(r => setTimeout(r, 800));
    }
  }
  return { ok: false, error: friendly(lastErr?.message ?? String(lastErr)) };
}

function friendly(msg: string): string {
  if (/unauthenticated|unauthorized|invalid.*key|401/i.test(msg)) return "API Key 无效或已过期";
  if (/network request failed|fetch failed|network error|请求超时/i.test(msg)) return "网络请求暂时失败（连不上服务商接口），稍后点「刷新」重试；这不代表 Key 无效";
  return msg;
}

async function probeHttp(raw: ProbeRequest): Promise<ProbeResult> {
  // 类型和地址对不上（选了 OpenAI 兼容却填了 …/anthropic）时，按地址判断协议再探测
  const n = normalizeEndpoint(raw.type, raw.baseURL);
  const req: ProbeRequest = { ...raw, type: n.type, baseURL: n.baseURL || undefined };
  const key = req.apiKey ?? "";
  if (!key) return { ok: false, error: "请先填写 API Key" };
  if (req.type !== "anthropic" && !req.baseURL) return { ok: false, error: "请先填写 Base URL" };
  const base = (req.baseURL || "https://api.anthropic.com").trim().replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(base)) return { ok: false, error: "Base URL 必须以 http:// 或 https:// 开头" };

  // 按顺序试几个常见的模型列表地址，第一个拿到列表的算数；都不行就报最有用的那条错误
  let first: (ProbeResult & { keyBad?: boolean }) | undefined;
  let keyErr: (ProbeResult & { keyBad?: boolean }) | undefined;
  let derivedAuth = false;
  for (const c of listCandidates(req, key, base)) {
    const r = await probeOne(req, c.base, c.url, c.headers);
    if (r.ok) return r;
    // 我们猜出来的备用地址说「无权限」：只说明 Key 不能在那里查列表，不代表 Key 无效（可能只开通了部分服务）
    if (c.derived && r.keyBad) {
      derivedAuth = true;
      continue;
    }
    first ??= r;
    if (r.keyBad) keyErr ??= r;
  }
  if (keyErr) return keyErr;
  if (derivedAuth) return { ok: false, error: "这个地址不提供模型列表，请手动填写模型名。同一个 Key 在该服务商的通用接口上返回「无权限」，但这不一定是无效：Key 可能只开通了部分服务（如编程套餐），或区域对不上。" };
  return first ?? { ok: false, error: "没有拿到模型列表" };
}

/**
 * 可能放着模型列表的地址（去重，主地址在前）：
 *  - 用户把完整的 /chat/completions 或 /models 地址粘进来，先去掉；
 *  - 地址没带 /v1 的，再试 /v1/models；
 *  - Anthropic 兼容地址（…/anthropic）一般没有列表，同一个 Key 再去它的 OpenAI 兼容地址上取（智谱是 /paas/v4）。
 */
function listCandidates(req: ProbeRequest, key: string, rawBase: string): Array<{ base: string; url: string; headers: Record<string, string>; derived?: boolean }> {
  const bearer = { authorization: `Bearer ${key}` };
  const anth = { "x-api-key": key, "anthropic-version": "2023-06-01" };
  const base = rawBase.replace(/\/(chat\/completions|models)$/i, "");
  const out: Array<{ base: string; url: string; headers: Record<string, string>; derived?: boolean }> = [];
  const add = (b: string, url: string, headers: Record<string, string>, derived = false) => void (out.some(o => o.url === url) || out.push({ base: b, url, headers, ...(derived ? { derived } : {}) }));
  if (req.type === "anthropic") add(base, base + (base.endsWith("/v1") ? "" : "/v1") + "/models", anth);
  else {
    add(base, base + "/models", bearer);
    if (!/\/v\d+$/.test(base)) add(base, base + "/v1/models", bearer);
  }
  const root = base.replace(/\/anthropic(\/v1)?$/i, "");
  if (root !== base) {
    let host = "";
    try {
      host = new URL(base).hostname;
    } catch {
      /* 前面已经校验过 */
    }
    if (/(^|\.)(z\.ai|bigmodel\.cn)$/i.test(host)) add(root, root + "/paas/v4/models", bearer, true);
    add(root, root + "/v1/models", bearer, true);
    add(root, root + "/models", bearer, true);
  }
  return out;
}

async function probeOne(req: ProbeRequest, base: string, url: string, headers: Record<string, string>): Promise<ProbeResult & { keyBad?: boolean }> {
  try {
    const res = await timedFetch(url, headers);
    if (res.status === 401 || res.status === 403) return { ok: false, keyBad: true, error: "API Key 无效或没有权限" };
    if (!res.ok) return { ok: false, error: `服务商返回 HTTP ${res.status}` };
    const json: any = await res.json();
    // 有的服务商（如智谱的 Anthropic 兼容地址）出错也回 HTTP 200，把错误码放在正文里
    if (json && !Array.isArray(json) && (json.success === false || (typeof json.code === "number" && json.code !== 0 && json.code !== 200))) {
      const bad = json.code === 401 || json.code === 403;
      return { ok: false, keyBad: bad, error: bad ? "API Key 无效或没有权限" : `服务商返回错误：${String(json.msg ?? json.message ?? json.code).slice(0, 120)}` };
    }
    const list = Array.isArray(json) ? json : (json?.data ?? json?.models);
    if (!Array.isArray(list)) {
      const hint = req.type !== "anthropic" && /anthropic/i.test(base) ? "这是 Anthropic 兼容地址：请把类型改成 Anthropic，或换成该服务商的 OpenAI 兼容地址" : "请确认 Base URL 和类型是否对得上";
      return { ok: false, error: `没有拿到模型列表。${hint}` };
    }
    const arr: any[] = list;
    const models = arr.map(m => (typeof m === "string" ? m : (m?.id ?? m?.name))).filter((x): x is string => typeof x === "string" && !!x);
    const labels: Record<string, string> = {};
    for (const m of arr) if (m && typeof m === "object" && m.id && typeof m.display_name === "string") labels[m.id] = m.display_name;
    const user = req.skipUser ? undefined : await accountInfo(req, base, headers);
    return { ok: true, models: [...new Set(models)].sort(), labels, user };
  } catch (e: any) {
    return { ok: false, error: e?.name === "AbortError" ? "请求超时" : (e?.message ?? String(e)) };
  }
}

async function timedFetch(url: string, headers: Record<string, string>): Promise<Response> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), TIMEOUT_MS);
  try {
    return await fetch(url, { headers, signal: ac.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 从 Console 模型列表（/console/api/v1/models）里读出 OpenCode 套餐信息：
 * 回应里带 opencode-go 就说明这个 Key 的工作区订了 Go；当前地址不是 Go 地址时提醒切过去（不然按量扣余额，余额 0 就 402）。
 */
export function opencodePlanNote(consoleModels: any, baseURL: string): string | undefined {
  if (!consoleModels || typeof consoleModels !== "object" || Array.isArray(consoleModels)) return undefined;
  const go = (consoleModels as any)["opencode-go"];
  if (!go || typeof go !== "object") return undefined;
  const goCount = go.models && typeof go.models === "object" ? Object.keys(go.models).length : 0;
  const count = goCount ? `（${goCount} 个 Go 模型）` : "";
  if (isOpenCodeGo(baseURL)) return `Key 有效 · 已订阅 OpenCode Go${count}`;
  return `Key 有效 · 已订阅 OpenCode Go${count}。当前 Base URL 是按量计费的 Zen 地址，余额为 0 时会 402；要用 Go 套餐请把 Base URL 改成 https://opencode.ai/zen/go/v1`;
}

/** 通用的 OpenAI 兼容接口没有"查账号"的标准端点：能查到余额的服务商就带上余额，否则只说明 Key 有效。 */
async function accountInfo(req: ProbeRequest, base: string, headers: Record<string, string>): Promise<KeyUser> {
  try {
    const host = new URL(base).hostname;
    if (/(^|\.)opencode\.ai$/i.test(host)) {
      const key = (req.apiKey ?? "").trim();
      if (key) {
        const r = await timedFetch("https://opencode.ai/console/api/v1/models", { authorization: `Bearer ${key}` });
        if (r.ok) {
          const note = opencodePlanNote(await r.json().catch(() => null), base);
          if (note) return { note };
        }
      }
    }
    if (/(^|\.)deepseek\.com$/i.test(host)) {
      const r = await timedFetch(new URL("/user/balance", base).toString(), headers);
      if (r.ok) {
        const j: any = await r.json();
        const infos: any[] = Array.isArray(j?.balance_infos) ? j.balance_infos : [];
        if (infos.length) {
          const text = infos.map(b => `${b.total_balance} ${b.currency}`).join("，");
          return { note: `Key 有效 · 账户余额 ${text}${j.is_available === false ? "（余额不足，暂不可调用）" : ""}` };
        }
      }
    }
  } catch {
    /* 忽略，退回通用提示 */
  }
  return { note: req.type === "anthropic" ? "Key 有效（Anthropic 不提供查询账号信息的接口）" : "Key 有效（该服务商没有开放账号信息接口）" };
}
