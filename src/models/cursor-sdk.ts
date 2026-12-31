import type { AgentBackend, Asker } from "../core/types";
import { RETRY_DELAYS_MS, isRetryableRunError, retrySleep } from "../core/retry";
import { ASK_USER_DESCRIPTION, ASK_USER_JSON_SCHEMA, askOperator } from "../tools/ask-user";
import { PROMPT_RULES_VERSION } from "../prompt/agent-safety";
import { StreamMerge, collapseRepeatedReply, looksLikeFinishedReply } from "./stream-merge";
import fs from "node:fs";
import path from "node:path";
import { writeFileAtomicSync } from "../core/atomic-file";
import { loadImages } from "./images";

export interface CursorSdkOptions {
  id: string;
  apiKey: string;
  /** 会话存档文件（任务 → Agent id）。不给就取环境变量 HARNESS_SESSIONS_FILE；都没有则只在本次运行内记住 */
  sessionFile?: string;
  /** 同一个会话最多连用多少轮用户消息，超过自动新开一个（防服务端上下文随任务无限膨胀）；0 = 不轮换；不填默认 20 */
  sessionMaxRuns?: number;
  /** Cursor 模型 id，如 composer-2.5 */
  model?: string;
  /** 思考强度：越低想得越少、回得越快（模型支持才生效；不填默认 medium——模型默认档通常是 high，简单问题也按高强度想很久；要更深就在 provider 配置里设 high） */
  effort?: Effort;
  /** 快速模式（模型支持才生效；不填用模型自己的默认） */
  fast?: boolean;
}

export type Effort = "low" | "medium" | "high" | "xhigh";

type ModelItem = {
  id: string;
  parameters?: Array<{ id: string; values: Array<{ value: string }> }>;
  variants?: Array<{ params: Array<{ id: string; value: string }>; isDefault?: boolean; isMaxMode?: boolean }>;
};
export type ModelPick = { id: string; params?: Array<{ id: string; value: string }>; maxMode?: boolean };

const EFFORT_PARAM = /^(reasoning_effort|effort|reasoning)$/;
const EFFORT_RANK: Record<string, number> = { none: 0, low: 1, medium: 2, high: 3, xhigh: 4, "extra-high": 4, max: 5 };

/** 模型自己的档位名五花八门（xhigh / extra-high / max）：取和想要的档位最接近的那一个 */
function nearestEffort(values: string[], want: Effort): string | undefined {
  if (values.includes(want)) return want;
  const w = EFFORT_RANK[want];
  return [...values].filter(v => v in EFFORT_RANK).sort((a, b) => Math.abs(EFFORT_RANK[a] - w) - Math.abs(EFFORT_RANK[b] - w))[0];
}

/**
 * 按思考强度 / 快速模式，从模型目录里挑出对应的一个档位。
 * 不给任何偏好、模型没有这些参数、或者目录里没有对应组合时，只传模型 id（等于用模型自己的默认档）。
 * 其余参数（比如上下文长度）沿用模型的默认档，只改要改的。
 */
export function pickModelSelection(item: ModelItem, o: { effort?: Effort; fast?: boolean }): ModelPick {
  const variants = item.variants ?? [];
  const base = variants.find(v => v.isDefault) ?? variants[0];
  if (!base || (!o.effort && o.fast === undefined)) return { id: item.id };
  const defs = item.parameters ?? [];
  const changed = new Map<string, string>();
  const eff = defs.find(d => EFFORT_PARAM.test(d.id));
  if (o.effort && eff) {
    const v = nearestEffort(eff.values.map(x => x.value), o.effort);
    if (v) changed.set(eff.id, v);
  }
  const fastDef = defs.find(d => d.id === "fast");
  if (o.fast !== undefined && fastDef?.values.some(x => x.value === String(o.fast))) changed.set("fast", String(o.fast));
  if (!changed.size) return { id: item.id };
  const matches = (v: (typeof variants)[number], want: Map<string, string>) => [...want].every(([k, val]) => v.params.some(p => p.id === k && p.value === val));
  const full = new Map(base.params.map(p => [p.id, p.value] as const));
  for (const [k, v] of changed) full.set(k, v);
  // 先要求其余参数也和默认档一致；没有这个组合（比如大上下文没有快速档）就放宽到只看改动的参数，优先不开 max 的
  const hit = variants.find(v => v.params.length === full.size && matches(v, full)) ?? variants.filter(v => matches(v, changed)).sort((a, b) => Number(!!a.isMaxMode) - Number(!!b.isMaxMode))[0];
  if (!hit) return { id: item.id };
  return { id: item.id, params: hit.params.map(p => ({ id: p.id, value: p.value })), ...(hit.isMaxMode ? { maxMode: true } : {}) };
}

/** 模型目录每个 Key + 模型只取一次（取不到就用默认档，不能因此挡住对话） */
const PICKS = new Map<string, Promise<ModelPick>>();
/** 目录拿不到时冷却多久不重试（借鉴 Flowship 模型目录的失败冷却）：冷却期直接用默认档，别每轮都干等 8 秒 */
export const PICK_FAIL_COOLDOWN_MS = 60_000;
const PICK_COOLDOWN = new Map<string, number>();
export async function resolvePick(mod: any, o: CursorSdkOptions, id: string): Promise<ModelPick> {
  // 没设思考强度时默认 medium：模型的默认档通常是 high，简单问题（在吗/好的/确认一下）也按高强度推理，体感就是「想很久」。设了 effort 的（含配置里写明的）尊重原值；模型没有思考强度参数时 pickModelSelection 自然忽略。
  const effo: CursorSdkOptions = o.effort ? o : { ...o, effort: "medium" };
  const key = `${o.apiKey.slice(-8)}|${id}|${effo.effort ?? ""}|${o.fast ?? ""}`;
  let p = PICKS.get(key);
  if (!p && (PICK_COOLDOWN.get(key) ?? 0) > Date.now()) return { id };
  if (!p) {
    const load = (async () => {
      const list: ModelItem[] = await mod.Cursor.models.list({ apiKey: o.apiKey });
      const item = list.find(m => m.id === id);
      return item ? pickModelSelection(item, effo) : { id };
    })();
    // 8 秒拿不到目录就用默认档：定时器不用 unref（要可靠触发），竞速结束后统一清理
    let pickTimer: ReturnType<typeof setTimeout> | undefined;
    const pickTimeout = new Promise<ModelPick>(res => {
      pickTimer = setTimeout(() => res({ id }), 8000);
    });
    p = Promise.race([load, pickTimeout])
      .catch(() => ({ id }))
      .finally(() => {
        if (pickTimer) clearTimeout(pickTimer);
      });
    PICKS.set(key, p);
    void p.then(r => {
      // 挑到有参数的选择才长期缓存；没挑到（超时 / 网络错误 / 目录里没有这个模型）先冷却 60 秒再试，别每轮干等 8 秒
      if (r.params) PICK_COOLDOWN.delete(key);
      else {
        PICKS.delete(key);
        PICK_COOLDOWN.set(key, Date.now() + PICK_FAIL_COOLDOWN_MS);
      }
    });
  }
  return p;
}

/**
 * 大任务让主 Agent 拆开，交给只读的调研子代理并行去查，自己只汇总、写产物。
 * 子代理各自有独立上下文，查完只回精简结论，主 Agent 的上下文不会被几十个文件撑爆，也不会一个人串行跑到超时。
 */
/** 会话 → Cursor Agent id + 已连用轮数：内存里一份，另外落盘一份（有 sessionFile 时），软件重启后也能 resume 接回同一个 Agent */
const SESSIONS = new Map<string, { id: string; n: number; tools?: string }>();
/** 落盘的会话超过这么久没用就不再接回（Cursor 那边的存档也会过期） */
const SESSION_TTL_MS = 7 * 24 * 3600 * 1000;
/** 默认每个会话最多连用多少轮：超了就新开，避免服务端上下文随任务无限膨胀、每轮发送成本一直涨 */
const DEFAULT_SESSION_MAX_RUNS = 20;

type Stored = Record<string, { id: string; at: number; n?: number; tools?: string }>;

function readStore(file: string): Stored {
  try {
    const v = JSON.parse(fs.readFileSync(file, "utf8"));
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

function writeStore(file: string, s: Stored): void {
  try {
    writeFileAtomicSync(file, JSON.stringify(s));
  } catch {
    /* 存档失败只是下次接不回，不影响这一轮 */
  }
}

/** 工具集签名：工具名排序后哈希。会话创建时存档，续接时对不上就说明工具变了（插件启停 / 提问通道有无），旧会话不能再续——SDK 续接时是否换工具表没有保证，带着旧工具表续下去就是「点名了也挂不上、ask_user 也调不到」。 */
export function toolsetSig(names: Iterable<string>): string {
  const s = [...names].sort().join("\n");
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

/** 续接会话的签名构成：工具集 + 规则版本。签名对不上（工具变了、或规则改版了）就丢掉旧会话新开、带全量新规则——续接只发 resumePrompt，旧会话里的旧系统规则靠追加新版守则压不住 */
export function sessionSigFor(ask: boolean, hostToolNames: Iterable<string>): string {
  return toolsetSig([...(ask ? ["ask_user"] : []), ...hostToolNames, `rules:${PROMPT_RULES_VERSION}`]);
}

/** 取会话信息：先看内存，再看落盘的（过期的忽略）；n = 这个 Agent 已连用的轮数（新开为 0，每续接一轮 +1）；tools = 创建时的工具集签名（旧存档没有则 undefined，按过期处理） */
export function sessionInfo(key: string, file?: string): { id: string; n: number; tools?: string } | undefined {
  const m = SESSIONS.get(key);
  if (m) return m;
  const e = file ? readStore(file)[key] : undefined;
  return e && typeof e.id === "string" && Date.now() - e.at < SESSION_TTL_MS ? { id: e.id, n: e.n ?? 0, tools: e.tools } : undefined;
}

export function sessionGet(key: string, file?: string): string | undefined {
  return sessionInfo(key, file)?.id;
}

export function sessionSet(key: string, id: string, file?: string, tools?: string): void {
  const prev = SESSIONS.get(key) ?? (file ? readStore(file)[key] : undefined);
  const n = prev && prev.id === id ? (prev.n ?? 0) + 1 : 0;
  SESSIONS.set(key, { id, n, tools });
  if (!file) return;
  const s = readStore(file);
  const now = Date.now();
  for (const k of Object.keys(s)) if (now - (s[k]?.at ?? 0) >= SESSION_TTL_MS) delete s[k]; // 顺手清掉过期的
  s[key] = tools === undefined ? { id, at: now, n } : { id, at: now, n, tools };
  writeStore(file, s);
}

export function sessionDel(key: string, file?: string): void {
  SESSIONS.delete(key);
  if (!file) return;
  const s = readStore(file);
  if (key in s) {
    delete s[key];
    writeStore(file, s);
  }
}

/** 只清内存缓存（测试用：模拟软件重启） */
export function sessionsResetMemory(): void {
  SESSIONS.clear();
}

/** 给 Cursor Agent 的 ask_user 自定义工具：把它的提问转给操作人，等回答后返回（和自带 loop 的 ask_user 同一个通道、同一份回答格式）。
 *  waiting 计数在「等操作人回答」期间 >0：流停滞判定据此暂停——等回答时没有流事件是正常的，
 *  不暂停的话 60 秒停滞会把这一轮误判成断线取消，提问被关掉、Agent 按「跳过」往下走。 */
export function cursorAskTool(ask: Asker, signal: AbortSignal, waiting?: { n: number }) {
  return {
    description: ASK_USER_DESCRIPTION,
    inputSchema: ASK_USER_JSON_SCHEMA as unknown as Record<string, unknown>,
    execute: async (args: Record<string, unknown>): Promise<string> => {
      const raw = Array.isArray(args?.["questions"]) ? (args["questions"] as unknown[]) : [];
      const questions = raw
        .filter((q): q is Record<string, unknown> => !!q && typeof q === "object" && typeof (q as any).question === "string" && !!(q as any).question.trim())
        .map(q => ({
          question: String(q["question"]),
          ...(Array.isArray(q["options"]) ? { options: (q["options"] as unknown[]).filter((x): x is string => typeof x === "string") } : {}),
          ...(q["multiple"] === true ? { multiple: true } : {}),
          ...(q["allow_text"] === false ? { allow_text: false } : {}),
        }));
      if (!questions.length) return JSON.stringify({ answered: false, note: "questions 为空或格式不对，没有向操作人提问。请带上至少一个问题再调用。" });
      if (waiting) waiting.n++;
      try {
        return await askOperator(questions, ask, signal);
      } finally {
        if (waiting) waiting.n--;
      }
    },
  };
}

/** 自动重连：最多几次、每次等多久（毫秒）——与全局重试策略（core/retry）同一套，不再各写一份 */
export const RECONNECT_DELAYS = RETRY_DELAYS_MS;

/** 判断一次失败是不是「连接 / 服务端临时问题」：这类值得原地重连续跑，别的（鉴权、额度、参数错误）重试也没用 */
export { isRetryableRunError as isRetryable };

/** 重连后发给同一个 Agent 的话：它自己记得做到哪了，只需要告诉它「刚才断了、接着干」 */
export const RECONNECT_PROMPT = "（系统消息：刚才连接中断，你上一轮被打断了。请从中断的地方继续——已经完成的不用重做、已经说过的不用重复，接着往下做完。）";

/** 连接类操作超过这么久还没动静就当断线处理：不再干等 SDK 内部重试到超时（实测光等就等了 68 秒，用户只看到「等待开始处理」、不知道是在重连还是卡死） */
export const CONNECT_TIMEOUT_MS = 30_000;
/** 流式输出停滞这么久没有任何事件、且没有工具在跑：取消这一轮、走自动重连（重连时能看到进度、能续接）。工具正在执行（长命令）时流静默是正常的，不算停滞（见 consume 里的 openTools 豁免，与 Flowship / 自驱 loop 对 pendingTools 的豁免同口径） */
const STALL_MS = 60_000;

export function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const t = new Promise<never>((_, rej) => {
    // 不用 unref：连接类兜底必须在宿主里可靠触发（finally 里统一清理，ref 不会拖住退出）
    timer = setTimeout(() => rej(new Error(`connect timeout: ${label}（${Math.round(ms / 1000)}s 无响应）`)), ms);
  });
  return Promise.race([p, t]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/** 一行过程文本对「正在执行的工具」计数的影响：🔧 发起 +1、✓/✗ 结束 -1，其余 0。用来认「流静默是因为工具还在跑（长命令），不是断线」 */
export function toolLineDelta(line: string): number {
  if (/^🔧\s*\S+/.test(line)) return 1;
  if (/^\s*[✓✗]\s*\S+/.test(line)) return -1;
  return 0;
}

/**
 * 连不上类错误说人话：是否算「连不上」用全产品共用的重试判断（core/retry 的 isRetryableRunError），不在这里另写一份关键词表；
 * 保留英文原文（其它地方的重试判断还认得）。非连接类错误（鉴权/参数等）原样返回。
 */
export function friendlyConnError(e: unknown): Error {
  const msg = e instanceof Error ? e.message : String(e ?? "");
  if (isRetryableRunError(e)) {
    return new Error(`Cursor 服务暂时连不上（${msg}）。已自动重连过，稍等再试一次；老不通多半是本机网络或代理问题。`);
  }
  return e instanceof Error ? e : new Error(msg);
}

export const SUBAGENTS: Record<string, { description: string; prompt: string; model: "inherit" }> = {
  researcher: {
    description: "只读调研：在指定仓库 / 目录里查某一个具体问题（某个模块怎么实现、某类脚本怎么写、某个接口被谁调用），返回带 path:line 的精简结论。可以同时派多个，各查各的。",
    prompt: [
      "你是只读调研子代理，只回答主 Agent 交给你的那一个具体问题。",
      "- 只读：不改文件、不跑会改文件的命令、不提交、不推送。",
      "- 先 grep / 按文件名定位，再只读相关片段；能一次并行发出的读取就一次发出；同一文件不重复读。",
      "- 查到够回答问题就停，不要扩大范围。",
      "- 最后只回一份精简结论：每条结论带 `仓库/路径:行号` 出处；查不到的明确写「没找到」，不要编。不要贴大段源码，最多引用几行关键代码。",
    ].join("\n"),
    model: "inherit",
  },
};

/**
 * Cursor SDK（@cursor/sdk）后端：创建本地 Agent，在任务工作目录里执行，并把过程流式回传。
 * 注意：Cursor Agent 用的是它自己的文件/终端工具，运行在宿主机上，不受本 harness 的路径沙箱约束。
 * 包为可选依赖，只有用到时才动态加载。
 */
export function cursorSdk(o: CursorSdkOptions): AgentBackend {
  return {
    id: o.id,
    // 本后端内部已按同一套策略重连（见下面 consume 的重连循环），外层 loop 不再叠一轮重试
    selfRetrying: true,
    async run({ prompt, resumePrompt, sessionKey, freshSession, images, cwd, signal, onProgress, ask, hostTools }) {
      const pkg = "@cursor/sdk";
      let mod: any;
      try {
        // 导入也设限时：某些环境下首次加载（包文件被扫描/解压）可能迟迟不返回，之前这里没有任何兜底，会让整轮永远停在第一条状态之前
        mod = await withTimeout(import(/* @vite-ignore */ pkg), CONNECT_TIMEOUT_MS, "加载 @cursor/sdk");
      } catch (e: any) {
        if (String(e?.message ?? e).includes("connect timeout")) throw new Error(`加载 @cursor/sdk 超时（${CONNECT_TIMEOUT_MS / 1000} 秒没加载完）：多半是本机文件扫描慢或刚更新完，稍等再试一次`);
        throw new Error("未安装 @cursor/sdk，请先执行 npm i @cursor/sdk（需要 Node >= 22.13）");
      }
      // settingSources: []：不加载本机 Cursor 里的用户 / 团队规则、技能、hooks（比如「多调度 subagents」「必须调用 xxx」这类账号级规则）。
      // 它们会让 Agent 多走很多步、多花 token；项目规则文件需要时由提示词让它自己去读。
      // 有人可以回答（桌面端的对话）时，给 Agent 挂 ask_user（SDK 的 customTools，在本进程里执行、不需要它再申请批准）：
      // 遇到要用户拍板的事让它先问，而不是自己挑一个做；飞书群、命令行这类没人在电脑前的场景不挂
      const pick = await resolvePick(mod, o, o.model ?? "composer-2.5");
      // 本进程工具（提问 / 宿主工具）的执行（含等操作人回答、等批准）期间流是静默的：计数给停滞判定暂停用
      const waiting = { n: 0 };
      const wrapTool = (t: any) => ({
        ...t,
        execute: async (a: any) => {
          waiting.n++;
          try {
            return await t.execute(a);
          } finally {
            waiting.n--;
          }
        },
      });
      const agentOpts = { apiKey: o.apiKey, model: pick, local: { cwd, settingSources: [], ...(ask || hostTools ? { customTools: { ...(ask ? { ask_user: cursorAskTool(ask, signal, waiting) } : {}), ...Object.fromEntries(Object.entries(hostTools ?? {}).map(([k, t]) => [k, wrapTool(t)])) } } : {}) }, agents: SUBAGENTS };
      // 同一个任务的后续步骤续接同一个 Agent：它记得读过的文件和做过的事，不用每一步从头探索
      const keyId = sessionKey ? `${sessionKey}|${o.model ?? ""}|${cwd}` : undefined;
      const file = o.sessionFile ?? (process.env["HARNESS_SESSIONS_FILE"] || undefined);
      // 这一轮实际要挂给 Agent 的工具集签名：插件/MCP 启停、提问通道有无、规则改版，这个签名就变（旧会话带着旧工具表/旧规则跑，必须断开新开）
      const sig = sessionSigFor(!!ask, Object.keys(hostTools ?? {}));
      if (keyId && freshSession) sessionDel(keyId, file);
      const sess = keyId ? sessionInfo(keyId, file) : undefined;
      const maxRuns = o.sessionMaxRuns ?? DEFAULT_SESSION_MAX_RUNS;
      let known = sess && (maxRuns <= 0 || sess.n < maxRuns) ? sess.id : undefined;
      if (sess && !known) {
        // 续接太多次：服务端上下文随每轮变长，不新开则每轮发送成本一直涨；丢掉旧会话、新开一个（完整提示词照常发送，任务交接不丢）
        onProgress?.(`这个 Cursor 会话已连用 ${sess.n} 轮，自动新开会话以控制上下文…`, "status");
        sessionDel(keyId!, file);
      }
      if (sess && known && sess.tools !== sig) {
        // 工具集跟这个会话创建时对不上（或旧存档根本没记工具集）：续接可能带着旧工具表走（插件挂不上、ask_user 调不到），丢掉新开一个，完整提示词照常发送、交接不丢
        onProgress?.("工具集已变化（插件或提问通道），新开 Cursor 会话带上新工具…", "status");
        sessionDel(keyId!, file);
        known = undefined;
      }
      let agent: any;
      let resumed = false;
      // 续接/创建/提交/等待开始这类常规握手不再发 status 进度（界面底部状态行只留转圈+计时，嫌吵）；会话策略变化（连用超限/工具集变化/旧会话不可用）与断线重连仍提示
      if (known) {
        try {
          agent = await withTimeout(mod.Agent.resume(known, agentOpts), CONNECT_TIMEOUT_MS, "续接 Cursor 会话");
          resumed = true;
        } catch (e) {
          // 续接失败分类处理（对齐 Flowship runner）：网络/超时类保留会话锚点、直接报「稍等再试」，下一轮还续这个会话，
          // 别因为一次抖动就删掉好会话再被迫新开；确定性失败（过期/被清理/鉴权）才删锚点、下面新开一个
          if (signal.aborted || isRetryableRunError(e)) throw friendlyConnError(e);
          sessionDel(keyId!, file);
        }
      }
      if (!agent) {
        try {
          agent = await withTimeout(mod.Agent.create(agentOpts), CONNECT_TIMEOUT_MS, "创建 Cursor 会话");
        } catch (e) {
          throw friendlyConnError(e);
        }
      }
      if (keyId && agent.agentId) sessionSet(keyId, String(agent.agentId), file, sig);
      // 中断监听要在 send 之前就挂上：创建 / 提交任务期间点停止，不能等到 run 出来才响应
      let run: any;
      const onAbort = () => void run?.cancel?.();
      signal.addEventListener("abort", onAbort, { once: true });
      try {
        if (signal.aborted) throw new Error("已中断");
        const pics = loadImages(images);
        // 带图片时用 SDK 的多模态消息；图片路径也在 prompt 里，agent 想用文件工具再读也行
        const msg = (text: string) => (pics.length ? { text, images: pics.map(i => ({ data: i.data, mimeType: i.mime })) } : text);
        try {
          run = await withTimeout(agent.send(msg(resumed ? resumePrompt ?? prompt : prompt)), CONNECT_TIMEOUT_MS, "提交任务给 Cursor");
        } catch (e) {
          // 续接的旧会话发不出去：丢掉它，新开一个、带完整提示再发一次
          if (!resumed || signal.aborted) throw friendlyConnError(e);
          try {
            agent.close();
          } catch {
            /* 关不掉也无所谓 */
          }
          onProgress?.("旧会话不可用，新开一个 Cursor Agent…", "status");
          try {
            agent = await withTimeout(mod.Agent.create(agentOpts), CONNECT_TIMEOUT_MS, "创建 Cursor 会话");
            if (keyId && agent.agentId) sessionSet(keyId, String(agent.agentId), file, sig);
            run = await withTimeout(agent.send(msg(prompt)), CONNECT_TIMEOUT_MS, "提交任务给 Cursor");
          } catch (e2) {
            throw friendlyConnError(e2);
          }
        }
        if (signal.aborted) onAbort(); // send 返回前已经被中断：补一次取消
        const textMerge = new StreamMerge();
        const thinkMerge = new StreamMerge();
        try {
          const seen = new Set<string>();
          const consume = async (cur: any) => {
            // 长时间没有任何流事件（连接假死 / SDK 内部干等密钥交换）：取消这一轮，按连接超时走自动重连（界面能看到重连进度），不再无声干等到 SDK 自己超时
            const it = cur.stream()[Symbol.asyncIterator]();
            let pendingNext: Promise<IteratorResult<any>> | undefined;
            // 已发出还没回结果的工具调用数：>0 时流静默是「长命令还在跑」（编译/测试几分钟无事件很正常），不算断线（见下面停滞豁免）
            let openTools = 0;
            for (;;) {
              let nxt: IteratorResult<any>;
              const nextP = pendingNext ?? it.next();
              pendingNext = nextP;
              try {
                nxt = await withTimeout(nextP, STALL_MS, "等待 Cursor 回复");
                pendingNext = undefined;
              } catch (e) {
                // 本进程工具正等操作人（答题 / 批准）：没有流事件是正常的，不算断线——继续等同一个事件，
                // 等到操作人答完为止（没回答完绝不取消本轮、绝不按「跳过」往下执行；要停由用户点停止）
                // Cursor 自带工具（shell 长命令）执行期间同样静默：openTools>0 时取消这一轮只会把命令杀掉再白白重连——先等它跑完（真挂死有整轮时限兜底）
                if (e instanceof Error && e.message.startsWith("connect timeout") && (waiting.n > 0 || openTools > 0)) continue;
                try {
                  await cur.cancel?.();
                } catch {
                  /* 关不掉也无所谓 */
                }
                throw e;
              }
              if (nxt.done) break;
              for (const [line, kind] of describeMessage(nxt.value, seen)) {
                if (kind === "tool" || kind === "status" || kind === "error") {
                  if (kind === "tool" || kind === "error") openTools = Math.max(0, openTools + toolLineDelta(line));
                  textMerge.reset();
                  thinkMerge.reset();
                  onProgress?.(line, kind);
                  continue;
                }
                const merged = kind === "thinking" ? thinkMerge.take(line) : textMerge.take(line);
                if (merged) onProgress?.(merged, kind);
              }
            }
            // 流已结束但 wait() 本身不返回（SDK 假死）时给它封顶：超时按连接问题走已有自动重连，不无声干等到整轮时限
            return await withTimeout(cur.wait(), CONNECT_TIMEOUT_MS * 4, "等待 Cursor 本轮结束");
          };
          // 自动重连（借鉴 Flowship）：连接 / 服务端临时问题导致这一轮中断时，resume 同一个 Agent，
          // 告诉它「刚才断了、接着干」，而不是把错误直接甩给用户；最多 RECONNECT_DELAYS.length 次，每次等久一点
          let attempt = 0;
          const reconnect = async () => {
            for (;;) {
              attempt++;
              onProgress?.(`连接中断、正在自动重连（第 ${attempt}/${RECONNECT_DELAYS.length} 次）…`, "status");
              await retrySleep(RECONNECT_DELAYS[attempt - 1] ?? 8000, signal);
              if (signal.aborted) throw new Error("已中断");
              const id = String(agent.agentId);
              try {
                try {
                  agent.close();
                } catch {
                  /* 关不掉也无所谓 */
                }
                agent = await withTimeout(mod.Agent.resume(id, agentOpts), CONNECT_TIMEOUT_MS, "续接 Cursor 会话");
                run = await withTimeout(agent.send(RECONNECT_PROMPT), CONNECT_TIMEOUT_MS, "提交任务给 Cursor");
                onProgress?.("重连成功，Agent 接着做", "status");
                return;
              } catch (e) {
                if (signal.aborted || attempt >= RECONNECT_DELAYS.length || !isRetryableRunError(e)) throw friendlyConnError(e);
              }
            }
          };
          let r: any;
          for (;;) {
            let err: unknown;
            let thrown = false;
            try {
              r = await consume(run);
              if (r.status === "error" && isRetryableRunError(r.error?.message)) err = new Error(r.error?.message);
            } catch (e) {
              err = e ?? new Error("未知错误");
              thrown = true;
            }
            if (err === undefined) break;
            if (signal.aborted || attempt >= RECONNECT_DELAYS.length || !isRetryableRunError(err)) {
              if (thrown) throw err;
              break; // 不再重试：交给下面按 r.status 报原来的错
            }
            await reconnect();
          }
          if (signal.aborted) throw new Error("已中断");
          const streamed = textMerge.text.trim();
          const result = collapseRepeatedReply(String(r.result ?? "").trim() || streamed);
          // 结论已经写完，收尾状态却不是 finished：把结论交出去，别整轮标失败
          if (r.status !== "finished") {
            if (looksLikeFinishedReply(result)) return { text: result, usage: toUsage(r.usage) };
            throw friendlyConnError(r.error?.message ?? `Cursor run ${r.status}`);
          }
          return { text: result, usage: toUsage(r.usage) };
        } catch (e) {
          if (signal.aborted) throw e;
          const kept = collapseRepeatedReply(textMerge.text.trim());
          if (looksLikeFinishedReply(kept)) return { text: kept };
          throw e;
        } finally {
          signal.removeEventListener("abort", onAbort);
        }
      } finally {
        signal.removeEventListener("abort", onAbort);
        agent.close();
      }
    },
  };
}

const clip = (v: unknown, n: number, tool?: string): string => {
  let s: string;
  try {
    s = typeof v === "string" ? v : JSON.stringify(v) ?? "";
  } catch {
    s = String(v);
  }
  s = s.replace(/\s+/g, " ").trim();
  // 提问工具（自带 ask_user / 外部 MCP 的 ask_user）：问题和回答要完整显示在对话里当记录，放宽截断。
  // 在去转义后的文本上判断：MCP 包裹层会把结果再 JSON 转义一层（\"answered\":），
  // 直接在原文上匹配 "answered": 会因关引号被转义而漏判、按 600 截掉第二条以后的回答
  // （2026-12-31 实证：两问答完卡片只显示第一条）。上限按回答构造的上界放宽（问题≤500 字×6、
  // 自定义文本≤2000 字×6，转义后膨胀再留余量），而不是拍一个中间数。
  const plain = s.includes('\\"') ? s.replace(/\\"/g, '"') : s;
  if (/ask_user/.test(tool ?? "") || /"answered"\s*:\s*(?:true|false)/.test(plain) || (tool === "mcp" && /ask_user/.test(plain))) n = Math.max(n, 60000);
  return s.length > n ? s.slice(0, n) + "…" : s;
};

const STATUS_TEXT: Record<string, string> = {
  CREATING: "Cursor 正在创建运行环境…",
  RUNNING: "Cursor 已开始运行",
  FINISHED: "Cursor 运行结束",
  ERROR: "Cursor 运行出错",
  CANCELLED: "Cursor 运行已取消",
  EXPIRED: "Cursor 运行已过期",
};

/** 把 Cursor SDK 流里的一条消息翻译成界面能展示的过程行（思考 / 回复 / 工具 / 状态 / 错误） */
let describeFailures = 0;

export function describeMessage(m: any, seen?: Set<string>): Array<[string, "thinking" | "text" | "tool" | "status" | "error"]> {
  const out: Array<[string, "thinking" | "text" | "tool" | "status" | "error"]> = [];
  // SDK 偶尔发形状怪异的消息（版本漂移）：跳过这一条事件即可，不让一整轮因为一条过程行翻译失败而死掉；前几条留痕方便定位
  try {
  switch (m?.type) {
    case "thinking":
      // 流式增量里换行、空格这种纯空白的片段不能丢：段落、列表的换行就靠它们，丢了整段回复会糊成一团
      if (typeof m.text === "string" && m.text.length) out.push([m.text, "thinking"]);
      break;
    case "assistant":
      for (const b of m.message?.content ?? []) {
        if (b.type === "text" && typeof b.text === "string" && b.text.length) out.push([b.text, "text"]);
        else if (b.type === "tool_use") {
          if (typeof b.id === "string") seen?.add(b.id);
          out.push([`🔧 ${b.name} ${clip(b.input, 400, b.name)}`, "tool"]);
        }
      }
      break;
    case "tool_call": {
      // 工具调用有 running / completed 两次消息，参数在其中（有的只来 completed）：
      // 先发一行「🔧 名字 参数」，界面才知道这一步在做什么（读哪个文件、搜什么、跑什么命令）；已经发过就不重复
      const id = typeof m.call_id === "string" ? m.call_id : undefined;
      const started = id ? seen?.has(id) : false;
      if (!started || m.status === "running") {
        if (id) seen?.add(id);
        if (!started && (m.status === "running" || m.args !== undefined)) out.push([`🔧 ${m.name} ${m.args !== undefined ? clip(m.args, 400, m.name) : ""}`.trimEnd(), "tool"]);
      }
      if (m.status === "completed") out.push([`   ✓ ${m.name}${m.result !== undefined ? ` → ${clip(m.result, 600, m.name)}` : ""}`, "tool"]);
      else if (m.status === "error") out.push([`   ✗ ${m.name} 失败${m.result !== undefined ? `：${clip(m.result, 400)}` : ""}`, "error"]);
      break;
    }
    case "status": {
      const base = STATUS_TEXT[m.status] ?? `状态：${m.status}`;
      const failed = m.status === "ERROR" || m.status === "EXPIRED";
      out.push([m.message ? `${base}：${m.message}` : base, failed ? "error" : "status"]);
      break;
    }
    case "task":
      if (m.text?.trim()) out.push([m.text, "status"]);
      break;
    case "summary":
      if (m.status === "running") out.push(["Cursor 正在压缩对话上下文…", "status"]);
      else if (m.status === "error") out.push(["Cursor 压缩上下文失败（对话保持原样）", "error"]);
      break;
  }
  } catch (e) {
    if (++describeFailures <= 3) console.error(`[cursor-sdk] 事件翻译失败、已跳过一条流事件：${e instanceof Error ? e.message : String(e)}`);
  }
  return out;
}

/** Cursor SDK 的 usage 字段各家版本不一致、还可能带上成本 / 窗口等数字：只取明确的 token 字段，别把每个数字都加起来 */
function toUsage(u: any) {
  if (!u || typeof u !== "object") return undefined;
  const num = (k: string) => (typeof u[k] === "number" ? u[k] : 0);
  const input = num("inputTokens") || num("input_tokens") || num("promptTokens") || num("prompt_tokens");
  const output = num("outputTokens") || num("output_tokens") || num("completionTokens") || num("completion_tokens");
  const cached = num("cacheReadTokens") || num("cache_read_tokens") || num("cachedTokens") || num("cached_tokens");
  const total = num("totalTokens") || num("total_tokens") || input + output;
  if (!total) return undefined;
  return { input, output, total, ...(cached > 0 ? { cached } : {}) };
}
