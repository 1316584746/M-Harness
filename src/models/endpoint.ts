/**
 * 模型接口地址的识别与规整：用户常把「类型」和「地址」配错（最常见：选了 OpenAI 兼容，却填了 …/anthropic 结尾的
 * Anthropic 兼容地址，请求会打到 /anthropic/chat/completions 然后 404）。这里按地址本身判断真正的协议，
 * 并去掉粘贴时多带的接口路径，运行、探测、保存都走同一套规则。
 */

export type ModelType = "openai-compat" | "anthropic";

export interface NormalizedEndpoint {
  type: ModelType;
  /** 规整后的地址：不带结尾斜杠、不带 /chat/completions /v1/messages /models；anthropic 类型也不带结尾 /v1 */
  baseURL: string;
  /** 做了什么调整（给用户看的一句话）；没调整就是空数组 */
  notes: string[];
}

const ANTHROPIC_HOST = /^api\.anthropic\.com$/i;

/** 去掉多带的接口路径、查询串和结尾斜杠 */
export function cleanBase(raw: string): string {
  let s = (raw ?? "").trim();
  s = s.replace(/[?#].*$/, "");
  s = s.replace(/\/+$/, "");
  // 用户把完整接口地址粘进来了
  s = s.replace(/\/(v1\/)?(chat\/completions|messages|models|completions)$/i, (m, v) => (v ? "/v1" : ""));
  return s.replace(/\/+$/, "");
}

/** 只看地址：能确定协议就返回，不确定返回 undefined */
export function detectProtocol(baseURL: string): ModelType | undefined {
  let u: URL;
  try {
    u = new URL(cleanBase(baseURL));
  } catch {
    return undefined;
  }
  const segs = u.pathname.toLowerCase().split("/").filter(Boolean);
  if (ANTHROPIC_HOST.test(u.hostname) || segs.includes("anthropic")) return "anthropic";
  // 各家的 OpenAI 兼容路径：智谱 /paas/v4、通义 /compatible-mode/v1、…/openai
  if (segs.includes("paas") || segs.includes("compatible-mode") || segs[segs.length - 1] === "openai") return "openai-compat";
  return undefined;
}

export function normalizeEndpoint(type: string | undefined, baseURL: string | undefined): NormalizedEndpoint {
  const want: ModelType = type === "anthropic" ? "anthropic" : "openai-compat";
  const notes: string[] = [];
  let base = cleanBase(baseURL ?? "");
  if (baseURL && base !== baseURL.trim().replace(/\/+$/, "")) notes.push("已去掉地址里多余的接口路径");

  base = rewriteKnownGateways(base, notes);

  const real = base ? (detectProtocol(base) ?? want) : want;
  if (real !== want) {
    notes.push(real === "anthropic" ? "这是 Anthropic 兼容地址，已按 Anthropic 协议处理" : "这是 OpenAI 兼容地址，已按 OpenAI 协议处理");
  }
  // Anthropic 适配器会自己补 /v1/messages，所以地址里不能再带 /v1
  if (real === "anthropic" && /\/v1$/i.test(base)) base = base.replace(/\/v1$/i, "");
  return { type: real, baseURL: base, notes };
}

/**
 * 个别厂商「能列出模型的地址」和「该怎么聊」不是一回事。
 * OpenCode 有两条互不相通的计费线，地址不能混（混了就是 402 余额不足 / 429 套餐额度）：
 *  - 按量计费（Zen）：`https://opencode.ai/zen/v1`，官方 OpenAI 兼容地址是 https://opencode.ai/inference/openai/v1
 *  - Go 订阅：`https://opencode.ai/zen/go/v1`，官方地址是 https://opencode.ai/inference/go/openai/v1
 * 官方文档里的 /inference/go/... 以前会被误规整成 Zen（按量），订了 Go 也扣不到套餐、只报 402，这里按 go 段区分开。
 */
export function rewriteKnownGateways(base: string, notes: string[]): string {
  if (!base) return base;
  let u: URL;
  try {
    u = new URL(base);
  } catch {
    return base;
  }
  if (!/(^|\.)opencode\.ai$/i.test(u.hostname)) return base;
  const path = u.pathname.replace(/\/+$/, "").toLowerCase();
  if (!path) {
    notes.push("已补全为 OpenCode Zen：https://opencode.ai/zen/v1");
    return "https://opencode.ai/zen/v1";
  }
  const segs = path.split("/").filter(Boolean);
  const isGo = segs.includes("go");
  const isAnthropic = segs.includes("anthropic");
  const isInference = segs.includes("inference");
  const isZen = segs.includes("zen");
  if (!isInference && !isZen) return base;
  if (isAnthropic) {
    // Anthropic 兼容地址保留协议路径，交给 detectProtocol / anthropic 适配器
    const p = isGo ? "/inference/go/anthropic" : "/inference/anthropic";
    const target = `https://opencode.ai${p}`;
    if (base !== target) notes.push(`已规整为 OpenCode ${isGo ? "Go 套餐" : "按量"}的 Anthropic 兼容地址`);
    return target;
  }
  const target = isGo ? "https://opencode.ai/zen/go/v1" : "https://opencode.ai/zen/v1";
  if (base !== target) {
    if (isGo) notes.push("已规整为 OpenCode Go 地址（https://opencode.ai/zen/go/v1，走 Go 套餐额度）");
    else if (isInference) notes.push("OpenCode Inference 网关免费额度紧、易 429；已改成 Zen（https://opencode.ai/zen/v1，与 Flowship 一致）。已订 Go 请用 https://opencode.ai/zen/go/v1");
    else notes.push("已补全为 OpenCode Zen：https://opencode.ai/zen/v1");
  }
  return target;
}

function opencodePath(baseURL: string): string[] | undefined {
  let u: URL;
  try {
    u = new URL(baseURL);
  } catch {
    return undefined;
  }
  if (!/(^|\.)opencode\.ai$/i.test(u.hostname)) return undefined;
  return u.pathname.toLowerCase().split("/").filter(Boolean);
}

/** 是否 OpenCode 地址 */
export function isOpenCodeHost(baseURL: string): boolean {
  return opencodePath(baseURL) !== undefined;
}

/** 是否 OpenCode Go 套餐地址（/zen/go/v1 或官方的 /inference/go/...） */
export function isOpenCodeGo(baseURL: string): boolean {
  return !!opencodePath(baseURL)?.includes("go");
}

/** 生成 OpenCode 会话 ID（x-opencode-session） */
export function newOpenCodeSession(): string {
  const c: any = (globalThis as any).crypto;
  const id = c?.randomUUID ? String(c.randomUUID()).replace(/-/g, "").slice(0, 24) : Math.random().toString(36).slice(2) + Date.now().toString(36);
  return `ses_mh_${id}`;
}

/**
 * OpenCode 的请求头：Go 套餐要求每条请求带稳定的 x-opencode-session（不带会 400 MissingSessionID），
 * 并按官方文档自报客户端；Zen 地址带上也没问题。
 */
export function opencodeHeaders(baseURL: string, sessionId: string): Record<string, string> {
  if (!isOpenCodeHost(baseURL)) return {};
  return { "x-opencode-session": sessionId, "user-agent": "M-Harness" };
}

/** 模型调用失败时给出可操作的说明（HTTP 状态 / 服务商正文里的错误码） */
export function explainModelError(status: number, detail: string, url: string): string {
  const tail = detail ? `（${detail.slice(0, 160)}）` : "";
  if (status === 404) return `请求地址不存在（404）：${url}。请检查 Base URL；OpenAI 兼容和 Anthropic 兼容是两种地址，类型要对得上${tail}`;
  if (status === 401 || status === 403) return `API Key 无效或没有权限（${status}）${tail}`;
  if (status === 402) {
    if (/billed from your balance|not your go subscription|opencode go model/i.test(detail)) {
      return `OpenCode：当前地址按量扣余额、不是 Go 套餐，余额为 0 被拒（402）。要用 Go 套餐请把 Base URL 改成 https://opencode.ai/zen/go/v1（官方的 https://opencode.ai/inference/go/openai/v1 会自动规整），刷新后选 Go 模型；或去控制台充值余额${tail}`;
    }
    return `账户余额不足或套餐已用完（402）${tail}`;
  }
  if (status === 429) {
    if (/GoUsageLimitError|OpenCode Go usage limit/i.test(detail)) {
      const w = /\((weekly|5-hour|monthly|daily)[^)]*\)/i.exec(detail)?.[0] ?? "";
      return `OpenCode Go 套餐额度用完了（429${w ? `，${w}` : ""}）：等额度重置，或到控制台 Go 页面打开 Use balance / 升级 Go Plus，也可以换别的提供方${tail}`;
    }
    if (/free usage limit|opencode\.ai\/go|subscribe to opencode go/i.test(detail)) {
      return `OpenCode 免费额度用完（429）。请把 Base URL 换成 https://opencode.ai/zen/v1 并选 *-free 模型，或开通 Go（https://opencode.ai/zen/go/v1）${tail}`;
    }
    return `请求太频繁或额度用完（429）${tail}`;
  }
  if (status === 400) {
    if (/MissingSessionID|x-opencode-session/i.test(detail)) {
      return `OpenCode Go 要求请求带 x-opencode-session 会话头（400 MissingSessionID）：请更新到支持 Go 的版本，或改用按量地址 https://opencode.ai/zen/v1${tail}`;
    }
    return `请求被服务商拒绝（400）：多半是模型名不对或参数不支持${tail}`;
  }
  return `服务商返回错误（${status}）${tail}`;
}

/** 有的服务商（如智谱）出错也回 HTTP 200，把错误放在正文 {code,msg,success:false} 里；识别出来就抛成可读的错误 */
export function bodyError(json: any, url: string): string | undefined {
  if (!json || typeof json !== "object" || Array.isArray(json)) return undefined;
  if (json.choices || json.content || json.data || json.output) return undefined;
  if (json.error) {
    const e = json.error;
    const msg = typeof e === "string" ? e : (e.message ?? e.msg ?? JSON.stringify(e));
    return explainModelError(Number(e.code ?? e.status) || 0, String(msg), url);
  }
  const failed = json.success === false || (typeof json.code === "number" && json.code !== 0 && json.code !== 200);
  if (!failed) return undefined;
  const code = Number(json.code) || 0;
  const msg = String(json.msg ?? json.message ?? "");
  // 业务码 500 + 404 NOT_FOUND 这类：正文里的 404 才是真实原因
  const inner = /\b(40[0-9]|429|5\d\d)\b/.exec(msg)?.[1];
  return explainModelError(inner ? Number(inner) : code, msg, url);
}
