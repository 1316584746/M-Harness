import path from "node:path";
import { ProviderRegistry, type HarnessConfig } from "./config";
import { ContextManager, toolsTokens } from "./core/context";
import { PausableDeadline } from "./core/deadline";
import { Guardrails, approveAll, denyAll, type Approver } from "./core/guardrails";
import { run } from "./core/loop";
import { createJsonlTrace, fanout, newRunId } from "./core/trace";
import { contextWindowFor } from "./models/context-windows";
import { providerCaps, type Asker, type Emit, type HostTool, type Msg, type RunResult, type Tool } from "./core/types";
import { askUserTool } from "./tools/ask-user";
import { toHostTools } from "./tools/host-tools";
import { AGENT_EFFICIENCY, AGENT_GUARDS, agentSafetyPrompt } from "./prompt/agent-safety";
import { pluginSeg, scopePluginTools } from "./prompt/plugin-scope";
import { askGuidePrompt } from "./prompt/ask-guide";
import { multiQuestionPrompt } from "./prompt/answer-questions";
import { incidentPrompt, looksLikeIncident } from "./prompt/incident";
import { builtinTools } from "./tools/builtin";
import { dingtalkProjectTools } from "./tools/dingtalk-project";
import { feishuProjectTools } from "./tools/feishu-project";
import { McpManager } from "./mcp/manager";
import { findToolHostTool, mcpNote, mcpSeg, MCP_MOUNT_MODEL_LIMIT, scopeMcpTools } from "./prompt/mcp-scope";
import { buildLoadToolsTool } from "./prompt/load-tools";
import { buildFindResourcesTool, KIND_LABEL } from "./prompt/resources";
import { customOfficePrompt } from "./prompt/office";
import { buildRulesSection } from "./prompt/rules";
import { scanSkills, skillTool, skillsPrompt, type Skill } from "./prompt/skills";
import { gitTools } from "./tools/git";
import { authEnvFor, createMergeRequest } from "./tools/git-hosts";

/** 调用方额外提供的工具（桌面端的插件工具）：prepare 里异步准备好，tools 同步取 */
export interface ExtraTools {
  tools(): Tool[];
  prepare(): Promise<void>;
  /** 只读的本机工具（如日志查询）：不走插件中心的按需挂载；本机运行与访客通道都提供，外部 Agent 直接执行（不弹审批） */
  readTools?(): Tool[];
  /** 软件「设置 → 连接」里已配好的连接（只给名字/类型/环境/是否启用，不含密码）：给模型 find_resources 找已有能力用 */
  connections?(): Array<{ name: string; kind: string; env?: string; machine?: string; enabled?: boolean; note?: string }>;
}

export interface TaskRequest {
  input: string;
  /** 用户原话。一句话里有多个问题时，用来拆开并要求逐条回答；不给就不拆整段 input，避免把上下文里的问句算进去 */
  question?: string;
  /** 这一轮最多几步；不给就用配置里的 limits.maxSteps */
  maxSteps?: number;
  /** 附带的图片（本机文件绝对路径），发给支持图片的模型 / Agent */
  images?: string[];
  /** 指定 provider，缺省用配置里的 defaultProvider */
  provider?: string;
  history?: Msg[];
  /** local：本机 CLI/桌面，沿用 guard 配置；channel：办公通道，默认只读 */
  mode?: "local" | "channel";
  /** 通道里的访客（群成员）：强制只读，且不会自动批准任何操作 */
  guest?: boolean;
  approve?: Approver;
  /** 能向操作人提问（只有桌面端的对话提供）；有它才给模型 ask_user 工具 */
  ask?: Asker;
  /** 给外部 Agent 额外挂的自定义工具（桌面端的 advance_next 等；只对 agent 类 provider 生效） */
  hostTools?: Record<string, HostTool>;
  emit?: Emit;
  signal?: AbortSignal;
  /** 覆盖工作区（沙箱根） */
  workspace?: string;
  /** 额外可写根（任务多仓时其它仓的隔离工作区目录）：主根之外的仓也能读写，去掉与主根相同的 */
  workspaceRoots?: string[];
  system?: string;
  /** 只对本次覆盖 provider 的默认模型 */
  model?: string;
  /** 只对本次覆盖思考强度（reasoning_effort / Cursor 思考档位；不改配置，不传用配置默认） */
  effort?: string;
  /** 本次不提供给模型的工具名 */
  disabledTools?: string[];
  /** 不挂插件工具（插件中心里启用的 GitLab / SSH / xxl-job 等）：用不到它们的步骤别让几十个工具说明拖慢每一步 */
  noPlugins?: boolean;
  /**
   * 插件工具按需挂载：给了就只挂这几段话里提到的插件（话里没提到的这一轮不挂）；不给就全挂。
   * 对「模型」和「外部 Agent」都生效——以前只挂给 Agent，模型对话仍把全部插件塞进 tools，挑选本身就会拖长思考。
   */
  pluginTexts?: string[];
  /** 外部 Agent 的会话标识（任务 / 对话 id）：同一个值会续接同一个 Agent，不用每一步从头探索 */
  sessionKey?: string;
  /** 开全新上下文：不续接旧 Agent */
  freshSession?: boolean;
}

/** 工具定义的「组」：同一个 MCP 服务 / 同一个插件算一组，整组挂或整组不挂 */
function toolGroupKey(name: string): string {
  if (name.startsWith("mcp__")) return name.split("__").slice(0, 2).join("__");
  if (name.startsWith("plugin__")) return name.split("__").slice(0, 2).join("__");
  return name;
}

const toolGroupLabel = (key: string): string => (key.startsWith("mcp__") || key.startsWith("plugin__") ? key.split("__")[1] ?? key : key);

/**
 * 可选工具（MCP / 插件）按组受工具定义 token 预算封顶；超出的整组不挂，并返回组名供提示里说明。
 * keepFirst：排第一的组无条件挂上（调用方已按得分排过序——用户点名要的插件不能因为预算紧被挤掉，否则就是「点了名也用不上」的死循环）。
 */
export function capToolGroups<T extends Tool>(tools: T[], budgetTokens: number, opts?: { keepFirst?: boolean }): { kept: T[]; dropped: T[]; droppedGroups: string[] } {
  const groups = new Map<string, T[]>();
  const order: string[] = [];
  for (const t of tools) {
    const key = toolGroupKey(t.name);
    if (!groups.has(key)) {
      groups.set(key, []);
      order.push(key);
    }
    groups.get(key)!.push(t);
  }
  const kept: T[] = [];
  const dropped: T[] = [];
  const droppedGroups: string[] = [];
  let used = 0;
  for (const [idx, key] of order.entries()) {
    const list = groups.get(key)!;
    const cost = toolsTokens(list);
    if (used + cost <= budgetTokens || (opts?.keepFirst && idx === 0)) {
      kept.push(...list);
      used += cost;
    } else {
      dropped.push(...list);
      droppedGroups.push(toolGroupLabel(key));
    }
  }
  return { kept, dropped, droppedGroups };
}

/** 简单问题的长度门槛（字符）：一句话短问题用低思考强度跑。单一通用门槛，不按问法内容写死。 */
const SIMPLE_MAX_CHARS = 40;

/**
 * 简单问题判定（通用规则，不看具体问法/关键词）：去掉开头 @ 提及后，单行、无代码块、且不超过上面的长度门槛。
 * 命中的自动用低思考强度跑（模型照常答），省时间省 token；不命中的一律按原档位跑，不猜。
 */
export function isSimpleQuestion(text: string): boolean {
  const q = text.trim().replace(/^@\S+\s*/, "");
  if (!q || q.length > SIMPLE_MAX_CHARS) return false;
  if (/[\n`]/.test(q)) return false;
  return true;
}

/** 访客查询例外里要拒掉的写类动作：出现在工具名分段（_ 或 - 分隔）里、或参数文本里 */
const GUEST_MUTATING_NAME = /(^|[_\-])(write|edit|update|delete|insert|drop|alter|truncate|create|upload|rename|move|remove|send|publish|merge|commit|push|checkout|switch|reset|clean|kill|unlink|add|save|run|approve|submit|put|post|patch|set)($|[_\-])/i;
const GUEST_MUTATING_TEXT =
  /\b(rm|mv|cp|mkdir|rmdir|touch|tee|chmod|chown|kill|shutdown|reboot|halt|poweroff)\b|\b(set-content|out-file|add-content|clear-content|remove-item|new-item|move-item|copy-item|rename-item)\b|\bgit\s+(add|commit|push|checkout|switch|reset|clean|merge|rebase|rm|mv|apply|stash|cherry-pick|revert)\b|\b(update|insert\s+into|delete\s+from|replace\s+into|drop\s+(table|database|schema|index|view)|alter\s+table|truncate|create\s+(table|database|schema|index|view|user)|grant|revoke|lock\s+tables)\b|\b(python3?|node|perl|ruby|php|powershell|pwsh)\s+(-c|-e)\b|\b(python3?|node|perl|ruby|php)\s+\S+\.(py|js|pl|rb|php)\b|\b(bash|sh|zsh|cmd)\s+-[a-z]*c\b|\bdocker\s+(exec|run|cp|rm|rmi|stop|kill|start|restart|build|push|pull|compose)\b/i;

/**
 * 访客查询例外判定：只有插件/MCP 工具能走（内置的 run_command / write_file / git_mr 等永不放行——那是在主人机器上任意执行）；
 * 工具名带写类动词的拒（如 update_doc、create_mr、factory_run 造数）；参数文本里带写类命令/SQL 的拒（如 ssh 工具里 rm、SQL 里 DELETE）。
 * 这是启发式拦截不是硬保证：专用查询工具放开是需求口径，绕过它要用专用工具本身的写能力（如通用 SQL 执行器写库）——靠工具名/参数筛不住的部分，靠回复披露。
 */
export function guestQueryAllowed(tool: Tool, args: any): boolean {
  if (!tool.name.startsWith("mcp__") && !tool.name.startsWith("plugin__")) return false;
  const seg = tool.name.split("__").pop() ?? tool.name;
  if (GUEST_MUTATING_NAME.test(seg)) return false;
  let text = "";
  try {
    text = JSON.stringify(args ?? "").slice(0, 20000);
  } catch {
    return false;
  }
  // 先把 2>&1 / >&2 这类重定向写法摘掉，免得查日志的命令被误伤
  const cleaned = text.replace(/\d*>&\d+/g, " ");
  if (GUEST_MUTATING_TEXT.test(cleaned)) return false;
  if (/>>?/.test(cleaned)) return false;
  return true;
}

/** 准备阶段（连 MCP / 备插件工具）总预算：超了就跳过没就绪的先开跑，绝不让一轮永远停在「准备中」连整轮时限都够不着 */
const PREPARE_BUDGET_MS = 90_000;

/** 首事件硬界：prepare 内部 90 秒预算竞速之上再加一道独立硬界（所有运行入口共用：桌面 / 自动化 / 群通道）；
 * 到时仍未进主循环就按错误收尾。2026-12-30 教训：单层竞速定时器在打包版失效过（0.2.96 的 unref 回归），
 * 且保证必须落在共用层 runTask、不能每个入口各写一份（见 AGENTS.md 不变式 1）。 */
export const PREPARE_HARD_MS = 120_000;

/**
 * 等准备工作在预算内完成：到时（或被停止）就切断等待、返回 false；准备在预算内完事返回 true。
 * 准备本身的各子项（MCP 连接、插件进程启动/取工具清单）各自已有超时，但串行叠加、或某次等待超出预期会突破单项上限——这一层是总兜底。
 * 被切断后原 promise 继续在后台跑完（连接/缓存照常生效给下一轮），本轮只是不等它。
 */
export async function awaitPrepareBudget(p: Promise<unknown>, signal: AbortSignal | undefined, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const cut = new Promise<"cut">(res => {
    // 不用 unref：桌面端主进程有窗口常驻、ref 定时器不会拖住退出（且 finally 里统一清理）；实测个别宿主下 unref 的一次性定时器可能不触发，兜底就失效了
    timer = setTimeout(() => res("cut"), ms);
    onAbort = () => res("cut");
    if (signal?.aborted) res("cut");
    else signal?.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return (await Promise.race([p.then(() => "done" as const, () => "done" as const), cut])) === "done";
  } finally {
    if (timer) clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener("abort", onAbort);
  }
}

/** 装配好的运行时：配置 + provider 注册表 + 护栏 + trace，CLI / 通道 / 桌面端共用 */
export class Runtime {
  readonly registry: ProviderRegistry;
  readonly mcp: McpManager;
  private ownsMcp: boolean;
  private home?: string;
  private extra?: ExtraTools;
  private prepareHardMs: number;

  /** opts.mcp：由调用方持有的 MCP 连接（桌面端在配置重载之间复用连接）；不传则自己创建、dispose 时关闭 */
  constructor(readonly config: HarnessConfig, opts: { mcp?: McpManager; home?: string; extra?: ExtraTools; prepareHardMs?: number } = {}) {
    this.extra = opts.extra;
    this.prepareHardMs = opts.prepareHardMs ?? PREPARE_HARD_MS;
    this.registry = new ProviderRegistry(config);
    this.ownsMcp = !opts.mcp;
    this.mcp = opts.mcp ?? new McpManager();
    this.mcp.configure(config.mcpServers);
    this.home = opts.home;
  }

  /** 内置工具 + 已启用的外部系统工具 + 已连接的 MCP 工具 */
  get tools(): Tool[] {
    const fp = this.config.integrations.feishuProject;
    // 项目管理只接一个：同时配了就用飞书项目
    const dp = fp ? undefined : this.config.integrations.dingtalkProject;
    const repos = Object.fromEntries(Object.entries(this.config.repos).map(([k, r]) => [k, { ...r, path: path.resolve(r.path) }]));
    return [...builtinTools, ...gitTools(repos, u => authEnvFor(u, this.config.gitHosts), (u, r) => createMergeRequest(u, r, this.config.gitHosts)), ...(fp ? feishuProjectTools(fp) : []), ...(dp ? dingtalkProjectTools({ ...dp, bin: this.config.integrations.dingtalk?.bin ?? "dws" }) : []), ...this.mcp.tools(), ...(this.extra?.tools() ?? [])];
  }

  /** 工作区下所有技能（含已停用的，带 enabled 标记，供设置页展示）；任务多仓时把其它仓工作区一并扫（extraRoots） */
  allSkills(root = this.workspace, extraRoots?: string[]): Array<Skill & { enabled: boolean }> {
    const off = new Set(this.config.skills.disabled);
    return scanSkills({ root, extraRoots, home: this.home, dirs: this.config.skills.dirs, userDirs: this.config.skills.scanUserDirs }).map(s => ({ ...s, enabled: !off.has(s.name) }));
  }

  /** 连接 MCP 服务（已连接的不会重复连）；带总预算兜底，返回 false 表示预算内没准备完（本轮跳过没就绪的先开跑） */
  async prepare(signal?: AbortSignal): Promise<boolean> {
    return awaitPrepareBudget(
      (async () => {
        // MCP 连接与插件准备互不依赖，并行做省掉冷启动时串行叠加的等待（各自已有超时，预算仍是总兜底）
        const jobs: Promise<unknown>[] = [this.mcp.ensure()];
        if (this.extra) jobs.push(this.extra.prepare().catch(e => console.error("[prepare] 插件准备失败，本轮跳过插件能力继续跑:", e)));
        await Promise.all(jobs);
      })(),
      signal,
      PREPARE_BUDGET_MS,
    );
  }

  async dispose(): Promise<void> {
    if (this.ownsMcp) await this.mcp.dispose();
  }

  get workspace(): string {
    return path.resolve(this.config.workspace);
  }

  /**
   * 群里访客该用哪个模型。外部 Agent（Cursor / CLI）用它自己的文件和终端工具，不受本软件「只读」护栏约束，
   * 所以访客只能用「模型」类 provider（工具走本软件护栏）：首选的是就用它，否则依次退到全局默认（若是模型类）、第一个可用的模型类 provider；都没有返回 undefined。
   */
  guestProvider(preferred: string): string | undefined {
    // 只能由软件驱动的（driven）供给方：工具全走本软件护栏，外部 Agent 用不了这条约束
    const isModel = (n: string) => {
      try {
        return providerCaps(this.registry.get(n)).driven;
      } catch {
        return false;
      }
    };
    if (isModel(preferred)) return preferred;
    // 首选不可用（外部 Agent）时先退到全局默认里的模型类，实在没有才用第一个可用的模型类
    const def = this.config.defaultProvider;
    if (def && def !== preferred && isModel(def)) return def;
    return this.registry.names().find(isModel);
  }

  guardFor(mode: "local" | "channel", guest = false): Guardrails {
    const g = this.config.guard;
    const cfg = { ...g, policy: { ...g.policy } } as ConstructorParameters<typeof Guardrails>[0];
    // 群里的访客：写类一律拒，查询全部放开——read 放行、network 放行（http_request 仍受 SSRF/域名规则约束）、
    // exec/write 类的插件/MCP 工具走 guestQueryAllowed 查询例外（查库/查日志/只读接口）；内置 run_command 永不放行。
    if (mode === "channel" && (guest || this.config.channels.toolPolicy === "readonly")) {
      cfg!.policy = { ...cfg!.policy, write: "deny", exec: "deny", network: guest ? "allow" : "deny" };
      if (guest) cfg!.queryExecAllow = guestQueryAllowed;
    }
    return new Guardrails(cfg);
  }

  async runTask(req: TaskRequest): Promise<RunResult & { runId: string; traceFile: string; provider: string }> {
    const mode = req.mode ?? "local";
    const providerName = req.provider ?? this.config.defaultProvider;
    // 简单问题别用高思考强度硬想（费 token、答得慢）：短、无代码/链接的一句话问题自动降到 low（用户在界面上显式选的思考强度优先，不覆盖）
    const effo = req.effort ?? (isSimpleQuestion(req.question ?? req.input) ? "low" : undefined);
    const provider = this.registry.get(providerName, req.model, effo);
    // 能力只看声明不看厂商名：下面组装工具/提示/转发参数都按 caps 来（driven = 走软件 loop）
    const caps = providerCaps(provider);
    const runId = newRunId();
    const trace = createJsonlTrace(path.resolve(this.config.traceDir), runId);
    const emit = fanout(trace.emit, req.emit);

    const approveRaw =
      req.approve ?? (mode === "channel" && !req.guest && this.config.channels.autoApprove ? approveAll : denyAll);

    const root = req.workspace ? path.resolve(req.workspace) : this.workspace;
    // 任务多仓：其它仓的隔离工作区也挂上（去重、排除主根自己）
    const extraRoots = req.workspaceRoots?.some(r => typeof r === "string" && r.trim())
      ? [...new Set(req.workspaceRoots.filter(r => typeof r === "string" && r.trim()).map(r => path.resolve(r)).filter(r => r !== root))]
      : undefined;
    // 首事件硬界（独立于 prepare 内部的预算竞速，见 PREPARE_HARD_MS）：到时仍没备完就按错误收尾；
    // prepare 的 promise 继续在后台跑完（连接/缓存照常生效给下一轮），本轮只是不等它
    let hardTimer: ReturnType<typeof setTimeout> | undefined;
    const hardP = new Promise<"hard-timeout">(res => {
      hardTimer = setTimeout(() => res("hard-timeout"), this.prepareHardMs);
    });
    const prepRace = await Promise.race([this.prepare(req.signal).then(v => (v ? ("ready" as const) : ("cut" as const))), hardP]);
    if (hardTimer) clearTimeout(hardTimer);
    if (prepRace === "hard-timeout") {
      const msg = `准备阶段长时间无响应（已等待 ${Math.round(this.prepareHardMs / 1000)} 秒），这一轮已中止。可能是某个服务或插件在准备阶段卡住了，请重试一次。`;
      emit({ type: "agent_progress", line: msg, kind: "error" });
      return { reason: "error", text: "", error: msg, steps: 0, tokens: 0, messages: req.history ?? [], runId, traceFile: trace.file, provider: providerName };
    }
    const prepReady = prepRace === "ready";
    if (!prepReady && !req.signal?.aborted) emit({ type: "agent_progress", line: `准备超时（${Math.round(PREPARE_BUDGET_MS / 1000)} 秒）：部分 MCP / 插件还没就绪，这轮先跳过它们开跑`, kind: "status" });
    const skills = caps.driven ? this.allSkills(root, extraRoots).filter(s => s.enabled) : [];
    // 只读本机工具：本机运行照旧；访客通道也提供（它们本身就是只读查询工具，访客查询放开）
    const localRead = (req.guest || mode === "local") ? (this.extra?.readTools?.() ?? []) : [];
    const off = new Set(req.disabledTools ?? []);
    const take = (t: Tool) => !off.has(t.name);

    // 内置 / git / 项目工具单独一组；MCP 与插件要按需挂——整包塞进 tools 时，模型每步都在上百个说明里挑，思考会空转很久
    const fp = this.config.integrations.feishuProject;
    const dp = fp ? undefined : this.config.integrations.dingtalkProject;
    const repos = Object.fromEntries(Object.entries(this.config.repos).map(([k, r]) => [k, { ...r, path: path.resolve(r.path) }]));
    const coreTools = [
      ...builtinTools,
      ...gitTools(repos, u => authEnvFor(u, this.config.gitHosts), (u, r) => createMergeRequest(u, r, this.config.gitHosts)),
      ...(fp ? feishuProjectTools(fp) : []),
      ...(dp ? dingtalkProjectTools({ ...dp, bin: this.config.integrations.dingtalk?.bin ?? "dws" }) : []),
    ].filter(take);

    const scopeTexts = [req.input, ...(req.pluginTexts ?? [])];
    const allPluginTools = !req.noPlugins ? (this.extra?.tools() ?? []).filter(take) : [];
    const allMcpTools = this.mcp.tools().filter(take);
    const pluginScope = req.pluginTexts ? scopePluginTools(allPluginTools, scopeTexts) : undefined;
    const pluginTools = pluginScope ? pluginScope.keep : allPluginTools;

    // 模型走 API tools；外部 Agent 走 hostTools（接不住的后端 caps.hostTools=false，组装了也白组装，下面按声明收口）。
    // 两边 MCP 都按限额 / 点名挂载（模型限额更严）
    // 访客也挂 MCP：查询类工具靠护栏查询例外放行，写类工具被拒（原来访客完全不挂 MCP，查库/连服务器的工具根本没机会用）
    const wantMcp = caps.driven || (!req.guest && provider.kind === "agent" && !req.noPlugins);
    // 外部 Agent 的工具列表在会话创建时定死、轮内加不进来：靠「这轮提到才挂」会变成点名等下一轮。外部 Agent 一律全挂（封顶兜底），作用域只决定排序
    const mcpScope = wantMcp
      ? scopeMcpTools(allMcpTools, this.mcp.status(), scopeTexts, caps.driven ? MCP_MOUNT_MODEL_LIMIT : Number.POSITIVE_INFINITY)
      : undefined;

    // 工具定义每一步都要重发（不经过上下文裁剪）：MCP / 插件按整组受 token 预算封顶。
    // 实测工具定义能到 3 万 token 以上（长文本把十几个插件全触发 + 每个插件几十个工具），首步就要 40~60 秒。
    // 每模型上下文预算：窗口已知就按窗口的 8 折（留输出和工具结果余量，上限 60 万），认不出来的用配置值（默认 48000）
    const modelWin = contextWindowFor(req.model ?? this.registry.modelOf(providerName) ?? providerName);
    const contextTokens = modelWin ? Math.max(4000, Math.min(Math.floor(modelWin * 0.8), 600_000)) : this.config.limits.contextTokens;
    // 工具定义总量封顶：模型随预算放大但不超 14k token（每步重发、再多只是白读）；外部 Agent 不逐字重发、上下文也大，封顶放宽到 64k 只兜底
    const toolSchemaBudget = caps.driven ? Math.max(3000, Math.min(14000, Math.floor(contextTokens * 0.35))) : 65_536;
    // MCP 组 / 插件组都按点名得分排好序再封顶（点名命中的排最前先保、第一组无条件挂），按注册顺序先到先得会把排后面的挤掉
    const mcpRank = new Map((mcpScope?.named ?? []).map((s, i) => [s, i]));
    const mcpOrdered =
      mcpRank.size > 0
        ? (mcpScope?.keep ?? []).map((t, i) => ({ t, i, r: mcpRank.get(mcpSeg(t.name) ?? "") ?? Number.MAX_SAFE_INTEGER })).sort((a, b) => a.r - b.r || a.i - b.i).map(x => x.t)
        : (mcpScope?.keep ?? []);
    const capMcp = capToolGroups(mcpOrdered, toolSchemaBudget, caps.driven ? undefined : { keepFirst: true });
    const pluginRank = new Map((pluginScope?.ranked ?? []).map((s, i) => [s, i]));
    // 外部 Agent：挂全部启用插件（得分只决定封顶时的先后，不决定挂不挂）；模型：仍按作用域挂、缺的自己 load_tools 热挂
    const pluginCandidates = caps.driven ? pluginTools : allPluginTools;
    const pluginToolsOrdered =
      pluginRank.size > 1
        ? pluginCandidates.map((t, i) => ({ t, i, r: pluginRank.get(pluginSeg(t.name) ?? "") ?? Number.MAX_SAFE_INTEGER })).sort((a, b) => a.r - b.r || a.i - b.i).map(x => x.t)
        : pluginCandidates;
    const capPlugin = capToolGroups(pluginToolsOrdered, Math.max(1500, toolSchemaBudget - toolsTokens(capMcp.kept)), { keepFirst: true });
    const optionalMcp = capMcp.kept;
    const optionalPlugins = capPlugin.kept;
    // 未挂清单：模型看作用域没挂上的（能自己 load_tools 热挂）；外部 Agent 只看封顶真丢掉的组（其余都已挂上，别再说没挂）
    const pluginDropped = caps.driven ? [...new Set([...(pluginScope?.dropped ?? []), ...capPlugin.droppedGroups])] : capPlugin.droppedGroups;

    // 按需挂载时没挂上的插件 / MCP 工具（给模型 load_tools 自己按需挂）
    const mountedNames = new Set([...optionalMcp, ...optionalPlugins].map(t => t.name));
    const unmountedForLoad = [...allMcpTools, ...allPluginTools].filter(t => !mountedNames.has(t.name) && take(t));

    const baseTools =
      caps.driven
        ? [
            ...coreTools,
            ...optionalMcp,
            ...optionalPlugins,
            // 按需挂载时没挂上的插件 / MCP 工具：给模型一个 load_tools，自己判断需要就按关键词挂上（不用等用户点名）
            ...(unmountedForLoad.length ? [buildLoadToolsTool(unmountedForLoad)] : []),
            // 需要外部能力时先看软件里已经配了什么（连接 / 插件工具 / MCP / 技能），有就直接用，没有再报缺什么
            buildFindResourcesTool({
              connections: () => this.extra?.connections?.() ?? [],
              servers: () => this.mcp.status(),
              tools: () => this.tools,
              skills: () => this.allSkills(root, extraRoots).filter(s => s.enabled),
              mounted: () => [...optionalMcp, ...optionalPlugins].map(t => t.name),
            }),
            ...localRead.filter(take),
            ...(skills.length ? [skillTool(skills)] : []),
            ...(req.ask ? [askUserTool] : []),
          ]
        : coreTools;

    // 外部 Agent 用自己的终端和文件工具、不受路径沙箱约束：用提示词划好操作边界。
    // caps.ask=false 的后端接不住提问通道：提示里不许让它用不存在的 ask_user，改走「回复里说明、等用户决定」
    const safety = provider.kind === "agent" ? agentSafetyPrompt(root, !!req.ask && caps.ask) : undefined;
    // 模型同样需要效率与命令约束（以前只给效率提示，不落临时文件 / 不跑 --fix 这些没告诉它）
    const modelEfficiency = caps.driven ? `${AGENT_EFFICIENCY}\n\n${AGENT_GUARDS}` : undefined;
    const guard = this.guardFor(mode, req.guest);
    const signal = req.signal ?? new AbortController().signal;
    // 整次运行的超时：AI 等操作人回答问题 / 批准写操作的时间不算（否则人离开一会儿回来就是「运行超时」）
    const timeoutMs = (caps.driven ? this.config.limits.timeoutSec : Math.max(this.config.limits.timeoutSec, this.config.limits.agentTimeoutSec)) * 1000;
    const deadline = new PausableDeadline(timeoutMs);
    const approve: Approver = deadline.wrap(approveRaw);
    const ask: Asker | undefined = req.ask && deadline.wrap(req.ask);

    // 外部 Agent 自己有终端能跑 git，但它没法读仓库的分支约定、也没有托管平台令牌：把 git_repos（读）和 git_mr（建合并请求）挂给它
    const gitHost: Record<string, HostTool> = {};
    if (provider.kind === "agent" && caps.hostTools && mode === "local" && !req.guest) {
      for (const t of [...coreTools.filter(x => x.name === "git_repos" || x.name === "git_mr"), ...localRead.filter(take)]) {
        gitHost[t.name] = {
          description: t.description,
          inputSchema: (t.jsonSchema ?? { type: "object", properties: {} }) as Record<string, unknown>,
          execute: async args => {
            const parsed = t.schema.safeParse(args ?? {});
            if (!parsed.success) return `参数错误：${parsed.error.message}`;
            return t.run(parsed.data, { signal, root, extraRoots, ask }).catch(e => `工具异常：${e?.message ?? e}`);
          },
        };
      }
    }
    // 外部 Agent：插件 + MCP 挂 hostTools；模型已经把同批工具放进 baseTools。
    // 接不住 hostTools 的后端（纯 CLI / ACP）：不组装、不在提示里承诺这些工具，能力走 prompt 降级说明。
    const agentPlugins = provider.kind === "agent" && caps.hostTools ? optionalPlugins : [];
    const mcpHost: Record<string, HostTool> =
      provider.kind === "agent" && caps.hostTools && mcpScope
        ? {
            ...toHostTools(optionalMcp, { guard, approve, root, extraRoots, signal, ask, emit }),
            find_tool: findToolHostTool({
              servers: () => this.mcp.status(),
              tools: () => this.tools,
              skills: () => this.allSkills(root, extraRoots).filter(s => s.enabled),
              connections: () => this.extra?.connections?.() ?? [],
              mounted: () => [...optionalMcp, ...agentPlugins].map(t => t.name),
            }),
          }
        : {};
    const mcpPrompt =
      mcpScope && (caps.driven || caps.hostTools) && (optionalMcp.length || mcpScope.dropped.length || capMcp.droppedGroups.length || mcpScope.unavailable.length || this.mcp.status().length)
        ? mcpNote({ ...mcpScope, keep: optionalMcp, dropped: [...mcpScope.dropped, ...capMcp.droppedGroups] }, optionalMcp)
        : undefined;
    const hostTools =
      provider.kind === "agent" && caps.hostTools
        ? { ...toHostTools(agentPlugins, { guard, approve, root, extraRoots, signal, ask, emit }), ...mcpHost, ...gitHost, ...(req.hostTools ?? {}) }
        : undefined;

    // 按需挂载时没挂上的插件：模型自己调 load_tools 按需挂；外部 Agent 只能查（find_tool）后请用户点名
    const droppedNote = pluginDropped.length
      ? caps.driven
        ? `【未挂载的插件】为了少占上下文，这一轮先没挂这些插件的工具：${pluginDropped.join("、")}。需要时**自己调 load_tools（关键词 / 插件名）把它们挂上用**，不用等用户点名；确实没有（没装 / 没配）再告诉用户。`
        : caps.hostTools
          ? `【未挂载的插件】工具总量超限，这一轮没挂上这些插件的工具：${pluginDropped.join("、")}（其余插件都已挂上、直接可用，不用点名）。如果任务确实需要其中某个，先调 find_tool 查清它在不在软件里：在的话用一句话告诉用户工具太多这轮超限、关掉不常用的插件后就能挂上，不要长篇解释；确实没有（没装 / 连接没配）才说缺什么、去哪配。不要自己去装客户端或另找办法。`
          : `【未挂载的插件】这一轮没有挂上这些插件的工具：${pluginDropped.join("、")}。这轮你的运行方式里没有插件工具通道；如果任务确实需要它们，在回复里告诉用户“需要用 xxx 插件，请在话里点名”（用户在消息里点名后会按可用方式挂载），不要自己去装客户端或另找办法。`
      : undefined;
    const mountedPlugins = caps.driven ? optionalPlugins : agentPlugins;
    const pluginNote = mountedPlugins.length
      ? `【插件工具】你可以直接调用名字以 plugin__ 开头的工具，它们是用户在「插件中心」里允许你用的插件能力（${[...new Set(mountedPlugins.map(t => t.name.split("__")[1]))].join("、")}）。用户让你操作这些插件对应的东西（查数据库、发 HTTP 请求、连服务器等）时，优先用它们，不要自己去装客户端或另找办法；${req.guest ? "你这一轮是群成员访客：查询类工具直接用，写类操作会被护栏拒绝，不要换个办法绕过。" : "写操作会弹窗让用户批准。"}`
      : undefined;
    // 已配连接直接写进提示（只有名字/类型/环境、不含密钥）：agent 不用先调工具就知道查库/连服务器该找谁，
    // 也不会在没查过连接的情况下说「看不到」或反过来问用户要连接信息。访客运行同样给（只有名字/类型/环境、不含密钥，查询要靠它找连接）。
    const connBriefs = (this.extra?.connections?.() ?? []).filter(c => c.enabled !== false);
    const connectionsNote = connBriefs.length
      ? `【软件里已配的连接】设置 → 连接里已经配好了这些（密码等密钥不在这里、由连接工具自己持有）：${connBriefs.slice(0, 30).map(c => `${KIND_LABEL[c.kind] ?? c.kind}·${c.name}${c.env || c.machine ? `（${[c.env, c.machine].filter(Boolean).join(" / ")}）` : ""}`).join("、")}。需要查库 / 连服务器 / 查日志等外界能力时先看这份清单：清单里有的直接用对应插件 / MCP 工具（连接名照上面填，先列清单 → 看结构 → 只读查询），不要在没查过这份清单之前就说看不到、找不到，或反过来问用户要连接信息；清单里确实没有，才告诉用户缺什么、去哪配（设置 → 连接）。`
      : undefined;
    const system = [
      req.system ?? this.config.system,
      buildRulesSection(this.config.rules, root),
      skillsPrompt(skills),
      customOfficePrompt(this.config.office),
      safety,
      modelEfficiency,
      req.ask ? askGuidePrompt() : undefined,
      pluginNote,
      mcpPrompt,
      connectionsNote,
      mode === "local" && looksLikeIncident(req.input, ...(req.pluginTexts ?? [])) ? incidentPrompt() : undefined,
    ]
      .filter(Boolean)
      .join("\n\n");

    const result = await run({
      deadline,
      provider,
      tools: baseTools,
      system,
      input: [req.input, multiQuestionPrompt(req.question ?? ""), droppedNote].filter(Boolean).join("\n\n"),
      images: req.images,
      history: req.history,
      maxSteps: req.maxSteps ?? this.config.limits.maxSteps,
      timeoutMs,
      stallMs: this.config.limits.stallSec * 1000,
      retryDelaysMs: this.config.limits.retryDelaysMs,
      guard,
      approve,
      // 提问通道按声明转发：接不住 ask 的外部后端不给（给了也只会被忽略，但提示文案已按 caps 收口，这里保持一致）
      ask: provider.kind === "agent" && !caps.ask ? undefined : ask,
      ...(hostTools && Object.keys(hostTools).length ? { hostTools } : {}),
      context: new ContextManager({ maxTokens: contextTokens, reserveTokens: toolsTokens(baseTools) }, emit),
      emit,
      signal: req.signal,
      root,
      extraRoots,
      runId,
      caps,
      // 续接只在声明支持 resume 的后端启用；每次新进程的 CLI 不转发 sessionKey
      sessionKey: caps.resume ? req.sessionKey : undefined,
      freshSession: caps.resume ? req.freshSession : undefined,
    }).finally(() => deadline.dispose());
    return { ...result, runId, traceFile: trace.file, provider: providerName };
  }
}
