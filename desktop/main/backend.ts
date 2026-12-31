import { createHash } from "node:crypto";
import fs from "node:fs";
import { writeFileAtomic } from "./atomic";
import path from "node:path";
import os from "node:os";
import { LarkCliChannel, MH_PROFILE, autoStartDecision, isBound, runOnce } from "../../src/channels/lark-cli";
import { FeishuMirror } from "../../src/channels/mirror";
import { sendOnlineNotice } from "../../src/channels/online-notice";
import { loadImage, MAX_IMAGE_BYTES, MAX_IMAGES } from "../../src/models/images";
import { SessionManager } from "../../src/channels/session";
import { GroupMemory } from "../../src/channels/group-memory";
import { dropRemovedProviders, loadConfig, parseConfig, type HarnessConfig } from "../../src/config";
import { pruneTraces, readTrace, readTraceEnds } from "../../src/core/trace";
import type { AskAnswer, AskQuestion, HarnessEvent, Tool } from "../../src/core/types";
import { McpManager } from "../../src/mcp/manager";
import { firedPrompt, ScheduleBook, scheduleTool, waitTool } from "../../src/tools/schedule";
import { loadProjectRules } from "../../src/prompt/rules";
import { SKILL_NAME } from "../../src/prompt/skills";
import { Runtime } from "../../src/runtime";
import { probeKey } from "../../src/models/probe";
import { CLI_PRESETS } from "../../src/models/cli-agent";
import { checkAgyLogin, commandExists } from "../../src/models/cli-check";
import { formatAcpError } from "../../src/models/acp-client";
import { DEFAULT_ANTIGRAVITY_ACP_COMMAND } from "../../src/models/google-antigravity";
import { pricingForModels } from "../../src/models/model-pricing";
import { pingModel } from "../../src/models/ping";
import { forgetAccount, listAccounts, rememberAccount, vendorKey } from "../../src/tools/provider-accounts";
import { dwsCheckUpdate, dwsStatus, installCli, larkCheckUpdate, larkCreateProfile, larkProfileExists, larkStatus, loginCli, type LoginHooks } from "../../src/tools/cli-status";
import { feishuProjectSpaces, feishuProjectStatus } from "../../src/tools/feishu-project";
import { PluginMarket } from "./plugins";
import { AutomationEngine, type RunResult } from "./automation";
import { DefectWatcher } from "./defects";
import { dingtalkTransition, dingtalkTransitions, feishuRelatedBugs, feishuTransition, feishuTransitions, fetchDingtalkDefects, fetchFeishuDefects, fetchTesterMembers } from "./defects-source";
import { spawnCli } from "../../src/tools/cli-spawn";
import { ENTRY_NAME, type Defect, type DefectActResult, type DefectsResult, type DefectTransitions } from "../shared/defects";
import { DbxBridge } from "./dbx";
import { DshPlugins } from "./dsh-host";
import { netError } from "./neterr";
import { PluginHost } from "./pluginhost";
import { PluginAi, type AiHost } from "./plugin-ai";
import { ConnectionStore, plainBox, type SecretBox } from "./connections";
import { SlsService } from "./sls-service";
import type { SlsQueryReq } from "../shared/sls";
import { testConnection } from "./conn-test";
import { DbEngine } from "./db-engine";
import { DEFAULTS, type ConnTestResult, type Connection, type ConnectionInput } from "../shared/connections";
import { lostRepos, REPOS_BACKUP } from "./config-guard";
import { checkRepoUrl, PluginRepos, seedRepos } from "./pluginrepos";
import type { PluginReply, UiPlugin } from "../shared/pluginhost";
import { TODO_PLUGIN_ID, pickTodayTodos, type HomeTodosDTO } from "../shared/todos";
import type { Automation } from "../shared/automation";
import { applyInstall, applyUninstall, DBX_CATALOG_URL, installedOf, isForeignId, OFFICIAL_REPO_URL, parseMarketplace, partsText, type LocalPluginInfo, type MarketResult, type PluginEntry, type PluginRepo, type PlatformInfo, type ResourceItem, type ResourceRec, type ResourceScan } from "../shared/plugins";
import { fetchReadme, isRecKind, mcpRawFromReadme, topRepos, type RecRepo } from "./recommend";
import { importGithubRepo, parseGithubUrl } from "./repo-import";
import { copySkillFiles, PLATFORM_IDS, PLATFORM_NAME, platformFound, scanLocalFolder, scanPlatform, type LocalScan, type PlatformId } from "./local-import";
import { ApprovalGate, approvalPrompt, replyBody, replyModeOf, type TaskGroupBinding } from "../../src/channels/group-task";
import { sweepAttachments, withRetry } from "../../src/channels/feishu-api";
import { ProgressText, type StreamHandle } from "../../src/channels/stream";
import type { IncomingMessage } from "../../src/channels/types";
import { createChat, fetchWorkItemChat, inspectChat, parseChatRef, type WorkChat } from "../../src/tools/work-chat";
import { advanceNextTool } from "../../src/tools/advance-next";
import { findReplyImages } from "../../src/channels/images-out";
import { diffSnapshots, snapshotWorkTree, snapshotWorkTrees, type FileChange, type WorkSnap } from "../../src/tools/run-changes";
import { sweepScratch } from "../../src/tools/scratch";
import { readRunFileAbs, readRunPatch, readRunRoot, saveRunChanges } from "./run-changes-store";
import { fetchDingtalkTodos, fetchFeishuTodos, sortTodos, createFeishuSubtask, updateFeishuSubtask, type SubtaskCreated, type SubtaskResult, type SubtaskUpdate, type TodoSource } from "../../src/tools/workbench";
import { addChild, patchChild } from "../shared/todoPatch";
import { branchInfo, cloneRepo, commitPendingFiles, detectBaseBranch, diffStat, ensureOnBranch, fetchRepo, gitUserName, inspectRepo, listBranches, pendingChanges, repoStatus, runGit, startFeatureBranch, switchBranch, syncBaseBranch, type StartBranchResult } from "../../src/tools/git";
import { ensureWorktree, removeWorktree } from "../../src/tools/worktree";
import { authEnvFor, hostEnabled, probeHost } from "../../src/tools/git-hosts";
import type {
  AppState,
  ApprovalRequest,
  HostProbeDTO,
  IntegrationStatusDTO,
  IntegrationUpdateDTO,
  KeyProbeDTO,
  ModelTestDTO,
  McpServerDTO,
  ProviderInfo,
  RuleFileDTO,
  SkillDTO,
  RepoInfo,
  RunOutcome,
  RunRequest,
  FeishuBotTestResult,
  TaskGroupBindingDTO,
  FeishuSetupResult,
  ToolInfo,
  TraceInfo,
  TraceLineDTO,
  WorktreeDTO,
} from "../shared/api";

/** 主进程向渲染进程推送消息的出口（由 Electron 层实现，便于脱离 Electron 测试） */
export interface Host {
  send(channel: string, payload: unknown): void;
  /** 界面是否已就绪（没有就不往里派飞书群里的任务消息） */
  ready?(): boolean;
  /** 飞书通道运行期间别让电脑睡眠（睡了就收不到群里的消息）；on=false 解除 */
  keepAwake?(on: boolean): void;
  /** 系统通知（没有就不弹） */
  notify?(title: string, body: string): void;
  /** 秘密落盘加密（系统 safeStorage）；没有就明文存在数据目录里 */
  secrets?: SecretBox;
  /** 系统剪贴板（插件的复制 / 粘贴用）；没有就不支持 */
  clipboard?: { readText(): string | Promise<string>; writeText(text: string): void | Promise<void> };
}

/** IPC 给渲染进程的精简事件：完整内容已在 trace；别把整份 messages / 超长思考塞过通道 */
function slimEventForUi(e: HarnessEvent): HarnessEvent {
  if (e.type === "model_call") return { ...e, messages: [] };
  if (e.type === "model_reply") {
    const reasoning = e.reply.message.reasoning;
    if (reasoning && reasoning.length > 8000) {
      return { ...e, reply: { ...e.reply, message: { ...e.reply.message, reasoning: reasoning.slice(0, 8000) } } };
    }
  }
  if (e.type === "tool_result" && e.output.length > 24_000) {
    return { ...e, output: e.output.slice(0, 24_000) + "\n…[界面已截断，完整输出见回放]" };
  }
  return e;
}

export const DEFAULT_CONFIG_TEXT = `{
  "defaultProvider": "deepseek",
  "workspace": ".",
  "traceDir": ".traces",
  "limits": { "maxSteps": 0, "timeoutSec": 3600, "contextTokens": 48000, "retryDelaysMs": [2000, 4000, 8000] },
  "guard": {
    "policy": { "read": "allow", "write": "allow", "exec": "allow", "network": "allow" }
  },
  "providers": {
    "deepseek": {
      "type": "openai-compat",
      "baseURL": "https://api.deepseek.com",
      "apiKey": "\${DEEPSEEK_API_KEY}",
      "model": "deepseek-chat"
    },
    "opencode": {
      "type": "openai-compat",
      "baseURL": "https://opencode.ai/zen/v1",
      "apiKey": "\${OPENCODE_API_KEY}",
      "model": "deepseek-v4-flash-free"
    },
    "openai": {
      "type": "openai-compat",
      "baseURL": "https://api.openai.com/v1",
      "apiKey": "\${OPENAI_API_KEY}",
      "model": "gpt-4o-mini"
    },
    "claude": { "type": "anthropic", "apiKey": "\${ANTHROPIC_API_KEY}", "model": "claude-sonnet-4-5" },
    "codex": { "type": "cli", "preset": "codex", "timeoutSec": 900 },
    "cursor": { "type": "cursor-sdk", "apiKey": "\${CURSOR_API_KEY}", "model": "composer-2.5" }
  },
  "channels": {
    "server": { "host": "127.0.0.1", "port": 8787 },
    "toolPolicy": "readonly"
  }
}
`;

interface Pending {
  runKey: string;
  tool: string;
  resolve: (ok: boolean) => void;
}

/** 桌面端后端：配置、运行、审批、trace、飞书通道。不依赖 Electron，便于测试。 */
export class Backend {
  readonly configFile: string;
  private rt!: Runtime;
  /** MCP 连接在配置重载之间保持，只重连有变化的服务 */
  private mcp = new McpManager();
  /** Agent 在对话里设的定时：到点把它留的话发回界面里同一个对话（只在内存里，关软件就没了） */
  private _schedules?: ScheduleBook;
  private get schedules(): ScheduleBook {
    // 定时落盘到数据目录的 schedule-items.json：重启恢复、过期补发（ScheduleBook 内部处理）
    return (this._schedules ??= new ScheduleBook(it => this.host.send("run:scheduled", { sessionKey: it.sessionKey, id: it.id, title: it.title, text: firedPrompt(it) }), undefined, path.join(this.home, "schedule-items.json")));
  }
  private configError?: string;
  private runs = new Map<string, AbortController>();
  /** 点停止但这一轮还没在 runs 里登记（停止比开跑先到）的一轮：run() 登记时立刻中止它，堵住「点了停止却拦不住、整轮跑完」 */
  private abortTomb = new Map<string, number>();
  /** 还有对话 / 任务在运行（自动更新要等它们跑完再重启） */
  get busy(): boolean {
    return this.runs.size > 0;
  }
  /** 飞书需求群里群主的消息：已派给界面里任务的对话、等着它开跑（reqId → 这条消息） */
  private groupPending = new Map<string, { msg: IncomingMessage; mode: "stream" | "whole"; ack: (ok: boolean) => void; at: number; /** 任务名：卡片标题用 */ title?: string }>();
  /** 正在跑的群消息（runKey → 这条消息），/stop 和收尾用 */
  private groupActive = new Map<string, IncomingMessage>();
  /** 写 / 执行要不要继续：群里问群主，群主回「确认」才继续（群消息和群里的确认共用一个） */
  private groupGate = new ApprovalGate();
  private pending = new Map<string, Pending>();
  private alwaysAllow = new Set<string>();
  private asks = new Map<string, { runKey: string; questions: AskQuestion[]; resolve: (a: AskAnswer[] | null) => void }>();
  private askSeq = 0;
  private approvalSeq = 0;
  private lark?: LarkCliChannel;
  private channelLogs: string[] = [];
  /** Antigravity 登录态缓存（提供方名 → 当时查的命令与是否已登录）：getState 同步读、refreshAgyLogin 异步刷 */
  private agyLogin = new Map<string, { cmd: string; ok: boolean }>();

  constructor(readonly home: string, private host: Host) {
    this.configFile = path.join(home, "harness.config.json");
    if (!fs.existsSync(this.configFile)) fs.writeFileSync(this.configFile, DEFAULT_CONFIG_TEXT, "utf8");
    this.dropMockFromFile();
    this.migrateStepLimit();
    this.migrateRunTimeout();
    this.migrateRunTimeout3600();
    this.migrateContextTokens();
    this.migrateOpenCodeBaseUrl();
    this.reload();
  }

  /**
   * 老版本默认把「每轮最多 20 步」写进了配置文件，glm 这类模型查个日志就用完被截断。现在默认不限步数（0）：
   * 配置里还是旧默认值 20 的，改成 0 一次；之后想限制的话自己再写（不会再被改回去）。
   */
  private migrateStepLimit(): void {
    const marker = path.join(this.home, ".limits-unlimited-steps");
    if (fs.existsSync(marker)) return;
    try {
      const j = JSON.parse(fs.readFileSync(this.configFile, "utf8").replace(/^\uFEFF/, ""));
      if (j?.limits && typeof j.limits === "object" && j.limits.maxSteps === 20) {
        j.limits.maxSteps = 0;
        writeFileAtomic(this.configFile, JSON.stringify(j, null, 2) + "\n", { encoding: "utf8" });
      }
      fs.writeFileSync(marker, "1", "utf8");
    } catch {
      // 配置文件本身有问题时交给 reload() 去报；下次启动再试
    }
  }

  /**
   * 老版本默认上下文预算 24k：对现在的模型太低了——工具定义就占 7~14k，消息只剩一万多，
   * 模型会反复重读文件 / 文档。仍是旧默认 24000 的一次改成 48000；用户自己写过别的值不碰。
   */
  private migrateContextTokens(): void {
    const marker = path.join(this.home, ".limits-context-48000");
    if (fs.existsSync(marker)) return;
    try {
      const j = JSON.parse(fs.readFileSync(this.configFile, "utf8").replace(/^\uFEFF/, ""));
      if (j?.limits && typeof j.limits === "object" && j.limits.contextTokens === 24000) {
        j.limits.contextTokens = 48000;
        writeFileAtomic(this.configFile, JSON.stringify(j, null, 2) + "\n", { encoding: "utf8" });
      }
      fs.writeFileSync(marker, "1", "utf8");
    } catch {
      // 配置文件本身有问题时交给 reload() 去报；下次启动再试
    }
  }

  /**
   * 老版本默认整轮 300 秒：思考链模型 + 一条 Maven/编译命令就经常「运行超时」。
   * 仍是旧默认 300 的，一次改成 1800；用户自己写过别的值不碰。
   */
  private migrateRunTimeout(): void {
    const marker = path.join(this.home, ".limits-run-timeout-1800");
    if (fs.existsSync(marker)) return;
    try {
      const j = JSON.parse(fs.readFileSync(this.configFile, "utf8").replace(/^\uFEFF/, ""));
      if (j?.limits && typeof j.limits === "object" && j.limits.timeoutSec === 300) {
        j.limits.timeoutSec = 1800;
        writeFileAtomic(this.configFile, JSON.stringify(j, null, 2) + "\n", { encoding: "utf8" });
      }
      fs.writeFileSync(marker, "1", "utf8");
    } catch {
      // 配置文件本身有问题时交给 reload() 去报；下次启动再试
    }
  }

  /**
   * 大方案 / 长开发一轮经常吃满 30 分钟（1800s）被掐断。
   * 仍是上一档默认 1800 的，一次改成 3600；用户自己写过别的值不碰。
   */
  private migrateRunTimeout3600(): void {
    const marker = path.join(this.home, ".limits-run-timeout-3600");
    if (fs.existsSync(marker)) return;
    try {
      const j = JSON.parse(fs.readFileSync(this.configFile, "utf8").replace(/^\uFEFF/, ""));
      if (j?.limits && typeof j.limits === "object") {
        let changed = false;
        if (j.limits.timeoutSec === 1800) {
          j.limits.timeoutSec = 3600;
          changed = true;
        }
        if (j.limits.agentTimeoutSec === 1800) {
          j.limits.agentTimeoutSec = 3600;
          changed = true;
        }
        if (changed) writeFileAtomic(this.configFile, JSON.stringify(j, null, 2) + "\n", { encoding: "utf8" });
      }
      fs.writeFileSync(marker, "1", "utf8");
    } catch {
      // 配置文件本身有问题时交给 reload() 去报；下次启动再试
    }
  }

  /**
   * OpenCode：把老的 Inference 网关地址改成 Zen（与 Flowship 一致），避免免费额度 429。
   * Go 地址（/inference/go/...）改成 Go（/zen/go/v1），不能掎成按量的 Zen（会 402）。
   * 已是 /zen 或 /zen/go 的不碰；每个提供方只改一次。
   */
  private migrateOpenCodeBaseUrl(): void {
    const marker = path.join(this.home, ".opencode-zen-base");
    if (fs.existsSync(marker)) return;
    try {
      const j = JSON.parse(fs.readFileSync(this.configFile, "utf8").replace(/^\uFEFF/, ""));
      let changed = false;
      const providers = j?.providers;
      if (providers && typeof providers === "object") {
        for (const p of Object.values(providers) as Array<{ type?: string; baseURL?: string }>) {
          if (p?.type !== "openai-compat" || typeof p.baseURL !== "string") continue;
          if (!/opencode\.ai/i.test(p.baseURL) || !/\/inference\b/i.test(p.baseURL)) continue;
          p.baseURL = /\/inference\/go(?:\/|$)/i.test(p.baseURL) ? "https://opencode.ai/zen/go/v1" : "https://opencode.ai/zen/v1";
          changed = true;
        }
      }
      if (changed) writeFileAtomic(this.configFile, JSON.stringify(j, null, 2) + "\n", { encoding: "utf8" });
      fs.writeFileSync(marker, "1", "utf8");
    } catch {
      // 配置文件本身有问题时交给 reload() 去报；下次启动再试
    }
  }

  /** 旧版本的配置文件里可能还留着内置的 mock 假模型：启动时把它从文件里清掉 */
  private dropMockFromFile(): void {
    try {
      const j = JSON.parse(fs.readFileSync(this.configFile, "utf8").replace(/^\uFEFF/, ""));
      if (dropRemovedProviders(j)) writeFileAtomic(this.configFile, JSON.stringify(j, null, 2) + "\n", { encoding: "utf8" });
    } catch {
      // 配置文件本身有问题时交给 reload() 去报
    }
  }

  /**
   * 后台查一次 Antigravity 登录态存进缓存：未登录的 agy 在选择器里标 problem，
   * 别一路绿灯让用户选了发消息才失败（每次配置刷新 / 启动预取时顺带刷）
   */
  private refreshAgyLogin(): void {
    for (const [name, pc] of Object.entries(this.config.providers)) {
      if (pc.type !== "google-antigravity") continue;
      const cmd = (pc.command ?? "").trim() || DEFAULT_ANTIGRAVITY_ACP_COMMAND;
      if (!commandExists(cmd, this.home)) continue;
      void checkAgyLogin(cmd)
        .then(ok => this.agyLogin.set(name, { cmd, ok }))
        .catch(() => {});
    }
  }

  /**
   * 发起运行前先查 Antigravity 登录态：未登录别真去 spawn ACP 吃 -32000，
   * 直接以与 ACP 失败一致的文案报错（界面会归到「还没登录」并指去 agy login）
   */
  private async antigravityLoginError(providerName: string): Promise<string | null> {
    const pc = this.config.providers[providerName];
    if (pc?.type !== "google-antigravity") return null;
    const cmd = (pc.command ?? "").trim() || DEFAULT_ANTIGRAVITY_ACP_COMMAND;
    if (!commandExists(cmd, this.home)) return null;
    let lg = this.agyLogin.get(providerName);
    if (!lg || lg.cmd !== cmd) {
      // 查失败（spawn 异常）不拦：走正常流程，让 ACP 的真实错误说话
      const ok = await checkAgyLogin(cmd).catch(() => true);
      this.agyLogin.set(providerName, { cmd, ok });
      lg = { cmd, ok };
    }
    return lg.ok ? null : formatAcpError({ code: -32000, message: "Authentication required" });
  }

  /** 启动后在后台把常用提供方的模型列表先取回来（顺带预热 @cursor/sdk），用户打开下拉时已经是现成的 */
  prefetchModels(): void {
    void this.refreshAgyLogin();
    const names = Object.entries(this.config.providers)
      .filter(([, c]: [string, any]) => {
        if (c.type === "google-antigravity") return true;
        return c.apiKey && ["cursor-sdk", "anthropic", "openai-compat"].includes(c.type);
      })
      .map(([n]) => n)
      .sort((a, b) => (a === this.config.defaultProvider ? -1 : b === this.config.defaultProvider ? 1 : 0))
      .slice(0, 4);
    for (const n of names) void this.providerModels(n).catch(() => {});
  }

  /** 重新读取配置并重建 Runtime；失败时保留旧 Runtime */
  private reload(): void {
    try {
      const { config } = loadConfig(this.configFile);
      // 记录目录锚定数据目录：相对路径在打包版按主进程工作目录拼（工作目录随启动方式变，记录会写丢）
      config.traceDir = this.resolve(config.traceDir);
      // 桌面端默认放行：没明确写策略的风险等级一律 allow，不再弹「需要你确认」（危险命令规则、生产库只读、群访客只读仍然拦截）；想要审批，在设置 → 工具权限里改成「询问」
      config.guard = { ...config.guard, policy: { write: "allow", exec: "allow", network: "allow", ...config.guard.policy } };
      this.rt = new Runtime(config, { mcp: this.mcp, home: this.home, extra: this.pluginAiExtra });
      this.configError = undefined;
    } catch (e: any) {
      this.configError = e?.message ?? String(e);
      const fallback = parseConfig({});
      fallback.traceDir = this.resolve(fallback.traceDir);
      this.rt ??= new Runtime(fallback, { mcp: this.mcp, home: this.home, extra: this.pluginAiExtra });
    }
  }

  get config(): HarnessConfig {
    return this.rt.config;
  }

  private resolve(p: string): string {
    return path.resolve(this.home, p);
  }

  getState(): AppState {
    const providers: ProviderInfo[] = this.rt.registry.names().map(name => {
      let problem: string | undefined;
      let kind: ProviderInfo["kind"] = "model";
      try {
        kind = this.rt.registry.get(name).kind;
      } catch (e: any) {
        problem = e?.message ?? String(e);
      }
      // cli / Antigravity ACP 还要查本机命令到底在不在：预置条目配置齐全不等于装好了，不查的话没装的 codex 也会一路绿灯、选了才发现跑不起来
      if (!problem) {
        const pc = this.config.providers[name];
        if (pc?.type === "cli") {
          const cmd = pc.command ?? CLI_PRESETS[pc.preset ?? ""]?.command;
          if (cmd && !commandExists(cmd, this.home)) problem = `找不到命令 ${cmd}（请先安装，或在设置里填绝对路径）`;
        } else if (pc?.type === "google-antigravity") {
          const cmd = (pc.command ?? "").trim() || DEFAULT_ANTIGRAVITY_ACP_COMMAND;
          if (!commandExists(cmd, this.home)) problem = `找不到命令 ${cmd}（请先安装 CLI，或填绝对路径）`;
          else {
            // 登录态缓存没查到（还没刷完）先不标问题；查到未登录就标出来，免得发消息才失败。
            // 这类连接方式没有 API Key，别提示去填 Key
            const lg = this.agyLogin.get(name);
            if (lg && lg.cmd === cmd && !lg.ok) problem = "未登录：请在终端运行 agy login，在浏览器完成 Google 账号授权";
          }
        }
      }
      return { name, desc: this.rt.registry.describe(name), kind, ...(this.config.providers[name] ? { type: this.config.providers[name]!.type } : {}), model: this.rt.registry.modelOf(name), problem };
    });
    return {
      home: this.home,
      configFile: this.configFile,
      configText: fs.readFileSync(this.configFile, "utf8"),
      configError: this.configError,
      defaultProvider: this.config.defaultProvider,
      workspace: this.resolve(this.config.workspace),
      traceDir: this.resolve(this.config.traceDir),
      providers,
      larkConfigured: !!this.config.channels.larkCli,
      larkBound: isBound(this.config.channels.larkCli),
      channel: { running: !!this.lark, logs: this.channelLogs.slice(-200) },
    };
  }

  /** 配置文件当前的原文（界面改配置前重新读一遍，避免用过期的副本把别处刚改的盖掉） */
  configText(): string {
    return fs.readFileSync(this.configFile, "utf8");
  }

  saveConfig(text: string): { ok: boolean; error?: string } {
    try {
      parseConfig(JSON.parse(text.replace(/^\uFEFF/, "")));
    } catch (e: any) {
      return { ok: false, error: e?.issues ? JSON.stringify(e.issues.slice(0, 3), null, 2) : (e?.message ?? String(e)) };
    }
    // 这次保存会让已登记的仓库变少：先把旧文件留一份（单个仓库被「移除」也会留，只留最近一次）
    try {
      const prev = fs.readFileSync(this.configFile, "utf8");
      if (lostRepos(prev, text).length) fs.writeFileSync(path.join(this.home, REPOS_BACKUP), prev, "utf8");
    } catch {
      // 读不到旧文件就不备份，不挡保存
    }
    writeFileAtomic(this.configFile, text, { encoding: "utf8" });
    const wasRunning = !!this.lark;
    this.channelStop();
    this.reload();
    void this.refreshAgyLogin();
    // 通道默认开启：按新配置重新拉起（改了允许名单、bin 之类都要重启才生效），用户不用再手动启动
    if (!process.env.HARNESS_NO_SETUP) {
      if (autoStartDecision(this.config.channels.larkCli).start) this.channelStart();
      else {
        if (wasRunning) this.log("配置已更新，飞书通道已停止（没有可用的「允许的用户」）。");
        void this.ensureChannel();
      }
    }
    return { ok: true };
  }

  // ───────────── 代码仓库 ─────────────

  /** dirs：仓库名 → 任务独立工作区目录。给了就用这个目录的分支 / 状态，没给用仓库自己的目录 */
  async listRepos(dirs?: Record<string, string>): Promise<RepoInfo[]> {
    const entries = Object.entries(this.config.repos);
    return Promise.all(
      entries.map(async ([name, r]) => {
        const main = this.resolve(r.path);
        const dir = dirs?.[name] ? path.resolve(dirs[name]) : main;
        return {
          name,
          path: dir,
          url: r.url,
          platform: r.platform,
          // 基线分支看仓库本体（工作区和它共用同一套分支）
          base: await detectBaseBranch(main, r.branches?.base).catch(() => undefined),
          status: await repoStatus(dir),
        };
      }),
    );
  }

  /** 多仓现状预查（发送前注入任务说明）：各目录的当前分支 + 未提交文件数；目录不存在 / 非仓库只记 error、不抛 */
  async repoStatusMulti(dirs: Record<string, string>): Promise<Array<{ name: string; branch?: string; changed: number; ahead: number; behind: number; error?: string }>> {
    const entries = dirs && typeof dirs === "object" ? Object.entries(dirs).filter(([, d]) => typeof d === "string" && d.trim()) : [];
    return Promise.all(
      entries.map(async ([name, d]) => {
        const st = await repoStatus(path.resolve(d)).catch((e): Awaited<ReturnType<typeof repoStatus>> => ({ exists: false, changed: 0, ahead: 0, behind: 0, error: e instanceof Error ? e.message : String(e) }));
        return { name, branch: st.branch, changed: st.changed, ahead: st.ahead, behind: st.behind, ...(st.error ? { error: st.error } : {}) };
      }),
    );
  }

  /** 任务的独立工作区目录：<数据目录>/worktrees/<任务id>/<仓库名> */
  taskWorktreeDir(taskId: string, repoName: string): string {
    const safe = (s: string) => s.replace(/[^\w.-]/g, "_").slice(0, 80) || "x";
    return path.join(this.home, "worktrees", safe(taskId), safe(repoName));
  }

  /** 任务分支名模板：仓库自己的优先，其次全局默认（参考 Flowship：feature/{storyId}-{taskTitle}） */
  branchTemplateOf(r?: { branchTemplate?: string }): string | undefined {
    return r?.branchTemplate?.trim() || this.config.branchTemplate?.trim() || undefined;
  }

  /** 给任务在这个仓库里建（或复用）独立工作区 + 自己的开发分支；不动仓库原来的目录（不切分支、不 stash、不 pull） */
  async taskWorktree(taskId: string, name: string, title: string, adopt = false, storyId?: string): Promise<WorktreeDTO> {
    const r = this.config.repos[name];
    if (!r) return { name, ok: false, error: "没有登记过这个仓库" };
    const main = this.resolve(r.path);
    const username = await gitUserName(main).catch(() => undefined);
    const res = await ensureWorktree(main, this.taskWorktreeDir(taskId, name), r.branches?.base, title, {
      env: r.url ? authEnvFor(r.url, this.config.gitHosts) : undefined,
      detach: !!r.readOnly,
      adopt,
      ...(storyId ? { storyId } : {}),
      ...(username ? { username } : {}),
      ...(this.branchTemplateOf(r) ? { template: this.branchTemplateOf(r) } : {}),
    });
    return { name, ...res };
  }

  /** 发消息前核对任务分支（参照 Flowship）：独立工作区被切到别的分支就自动切回任务自己的分支 */
  async ensureTaskBranch(dir: string, branch: string): Promise<{ ok: boolean; switched?: boolean; current?: string; error?: string }> {
    return ensureOnBranch(dir, branch);
  }

  /** 任务删除时清掉它的独立工作区（有未提交改动的 git 会拒绝，目录和分支都留着，返回原因） */
  async taskWorktreeRemove(items: Array<{ name: string; path: string }>): Promise<Array<{ name: string; ok: boolean; error?: string }>> {
    const root = path.join(this.home, "worktrees");
    const out: Array<{ name: string; ok: boolean; error?: string }> = [];
    for (const it of items) {
      const r = this.config.repos[it.name];
      const dir = path.resolve(it.path);
      // 只处理放在我们自己的 worktrees 目录下的，别删到别处
      if (!r || !(dir + path.sep).toLowerCase().startsWith((root + path.sep).toLowerCase())) {
        out.push({ name: it.name, ok: false, error: "不是这个任务的独立工作区" });
        continue;
      }
      out.push({ name: it.name, ...(await removeWorktree(this.resolve(r.path), dir)) });
    }
    return out;
  }

  /** 关联仓库时：把它同步到基线分支的最新代码（fetch → 切基线分支 → 快进拉取；有未提交改动先 stash 暂存再切） */
  async repoSync(name: string) {
    const r = this.config.repos[name];
    if (!r) return { ok: false, switched: false, pulled: false, error: "没有登记过这个仓库" };
    return syncBaseBranch(this.resolve(r.path), r.branches?.base, undefined, r.url ? authEnvFor(r.url, this.config.gitHosts) : undefined);
  }

  /** 「进行开发」开始前：给任务关联的每个仓库基于基线分支新建 feature-需求名称-日期 分支（只读仓库跳过） */
  async repoStartBranch(names: string[], title: string, dirs?: Record<string, string>, storyId?: string) {
    const out: Array<StartBranchResult & { name: string }> = [];
    for (const name of names) {
      const r = this.config.repos[name];
      if (!r) continue;
      if (r.readOnly) {
        out.push({ name, ok: true, skipped: "这个仓库被设为只读，没有新建分支" });
        continue;
      }
      // 有独立工作区的任务：分支关联时就建好了，这里不再去动任何目录
      if (dirs?.[name]) {
        const st = await repoStatus(path.resolve(dirs[name]));
        out.push({ name, ok: !st.error, branch: st.branch, reused: true, ...(st.error ? { error: st.error } : {}) });
        continue;
      }
      const main = this.resolve(r.path);
      const username = await gitUserName(main).catch(() => undefined);
      out.push({
        name,
        ...(await startFeatureBranch(main, r.branches?.base, title, {
          env: r.url ? authEnvFor(r.url, this.config.gitHosts) : undefined,
          ...(storyId ? { storyId } : {}),
          ...(username ? { username } : {}),
          ...(this.branchTemplateOf(r) ? { template: this.branchTemplateOf(r) } : {}),
        })),
      });
    }
    return out;
  }

  /** 联调 / 提测开始前：看每个仓的工作区有没有未提交的改动（应用内「确认提交」弹框用） */
  async repoPendingChanges(dirs: Record<string, string>): Promise<Array<{ name: string; dir: string; branch?: string; files: Array<{ path: string; status: string }>; error?: string }>> {
    const out: Array<{ name: string; dir: string; branch?: string; files: Array<{ path: string; status: string }>; error?: string }> = [];
    for (const [name, raw] of Object.entries(dirs ?? {})) {
      const dir = path.resolve(String(raw));
      const p = await pendingChanges(dir);
      out.push({ name, dir, ...(p.branch ? { branch: p.branch } : {}), files: p.files, ...(p.error ? { error: p.error } : {}) });
    }
    return out;
  }

  /** 弹框里点确认后，由应用直接提交（只 add 列出来的文件）；返回每个仓的结果 */
  async repoCommitPending(items: Array<{ dir: string; message: string; files?: string[] }>): Promise<Array<{ dir: string; ok: boolean; hash?: string; error?: string }>> {
    const out: Array<{ dir: string; ok: boolean; hash?: string; error?: string }> = [];
    for (const it of Array.isArray(items) ? items : []) {
      const dir = path.resolve(String(it?.dir ?? ""));
      const r = await commitPendingFiles(dir, String(it?.message ?? ""), Array.isArray(it?.files) ? it.files.map(String) : undefined);
      out.push({ dir, ...r });
    }
    return out;
  }

  /** 任务关联仓库（按配置里的名字）当前的改动行数合计 */
  async repoDiffStat(names: string[], dirs?: Record<string, string>): Promise<{ added: number; deleted: number; files: number; base?: string }> {
    const sum: { added: number; deleted: number; files: number; base?: string } = { added: 0, deleted: 0, files: 0 };
    for (const n of names) {
      const r = this.config.repos[n];
      if (!r) continue;
      const d = await diffStat(dirs?.[n] ? path.resolve(dirs[n]) : this.resolve(r.path), r.branches?.base);
      sum.base ??= d.base;
      sum.added += d.added;
      sum.deleted += d.deleted;
      sum.files += d.files;
    }
    return sum;
  }

  /** 任务专属文件夹（放这个任务的产出 / 附件），不存在就建一个 */
  taskFolder(id: string): string {
    const safe = id.replace(/[^\w.-]/g, "_").slice(0, 80) || "task";
    const dir = path.join(this.home, "tasks", safe);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  branchInfo(dir: string) {
    return branchInfo(path.resolve(dir));
  }

  fetchRepo(dir: string) {
    return fetchRepo(path.resolve(dir));
  }

  switchBranch(dir: string, branch: string) {
    return switchBranch(path.resolve(dir), String(branch));
  }

  listBranches(dir: string): Promise<string[]> {
    return listBranches(path.resolve(dir));
  }

  inspectRepo(dir: string) {
    return inspectRepo(path.resolve(dir));
  }

  cloneRepo(url: string, parentDir: string, name: string) {
    if (!/^[\w.-]+$/.test(name) || name === "." || name === "..") return Promise.resolve({ ok: false, error: "目录名只能包含字母、数字、下划线、点和短横线" });
    return cloneRepo(url, path.join(path.resolve(parentDir), name), undefined, authEnvFor(url, this.config.gitHosts));
  }

  /** 用令牌向托管平台查"我是谁"（令牌可以是尚未保存的） */
  probeGitHost(req: { platform: string; baseURL?: string; token?: string }): Promise<HostProbeDTO> {
    return probeHost(req);
  }

  // ───────────── 项目管理集成 ─────────────

  feishuProjectStatus() {
    const c = this.config.integrations.feishuProject;
    return feishuProjectStatus(c ?? { bin: "meegle" });
  }

  private cliSpec(kind: string): { bin: string; binArgs?: string[] } {
    if (kind === "lark") {
      const c = this.config.channels.larkCli;
      // 没绑定时也指向 M-Harness 专属配置：登录状态只看自己的机器人，不会把本机别的软件（如 Flowship）的登录当成自己的
      return { bin: c?.bin ?? "lark-cli", binArgs: isBound(c) ? c?.binArgs : ["--profile", MH_PROFILE] };
    }
    if (kind === "dws") return { bin: this.config.integrations.dingtalk?.bin ?? "dws" };
    if (kind === "agy") {
      // 登录态跟 agy 命令二进制走（与哪条提供方条目无关）：用第一条 Antigravity 配的命令（没配就默认 agy，常见安装位置自动定位）
      const hit = Object.values(this.config.providers).find(c => c.type === "google-antigravity");
      return { bin: (hit?.command ?? "").trim() || "agy" };
    }
    const c = this.config.integrations.feishuProject;
    return { bin: c?.bin ?? "meegle", binArgs: c?.binArgs };
  }

  async integrationStatus(kind: string): Promise<IntegrationStatusDTO> {
    if (kind === "lark") return larkStatus(this.cliSpec(kind));
    if (kind === "dws") return dwsStatus(this.cliSpec(kind));
    if (kind === "meegle") return this.feishuProjectStatus();
    return { installed: false, authenticated: false, detail: `未知集成：${kind}` };
  }

  async integrationCheckUpdate(kind: string): Promise<IntegrationUpdateDTO> {
    if (kind === "lark") return larkCheckUpdate(this.cliSpec(kind));
    if (kind === "dws") return dwsCheckUpdate(this.cliSpec(kind));
    return { supported: false, ok: true, message: "meegle 没有提供更新检查，请到官方文档查看新版本" };
  }

  /** 一键安装 / 升级官方 CLI（npm install -g）。登录仍需用户在终端完成 */
  integrationInstall(kind: string) {
    return installCli(kind, this.cliSpec(kind).bin);
  }

  /** 一键登录：走官方设备授权 / OAuth，链接由 hooks 交给界面打开；同一个 CLI 同时只允许一个登录流程 */
  private loggingIn = new Set<string>();
  async integrationLogin(kind: string, hooks: LoginHooks) {
    // 飞书：登录 = 创建（或连接）M-Harness 专属机器人 + 授权 + 启动通道，和 Flowship 一样并在同一个「登录」里
    if (kind === "lark") return this.feishuSetup(hooks);
    if (this.loggingIn.has(kind)) return { ok: false, message: "已经有一个登录流程在进行" };
    this.loggingIn.add(kind);
    try {
      return await loginCli(kind, this.cliSpec(kind), hooks);
    } finally {
      this.loggingIn.delete(kind);
      if (kind === "agy") void this.refreshAgyLogin();
    }
  }

  /** 工作台：只读拉取飞书项目 / 钉钉的待办；没启用的来源不调用 CLI */
  async workbenchTodos() {
    const fp = this.config.integrations.feishuProject;
    const dp = fp ? undefined : this.config.integrations.dingtalkProject; // 项目管理只接一个：同时配了就用飞书
    const off: TodoSource = { enabled: false, ok: true, items: [] };
    const [feishu, dingtalk] = await Promise.all([
      fp ? fetchFeishuTodos(fp) : off,
      dp ? fetchDingtalkTodos({ ...dp, bin: this.config.integrations.dingtalk?.bin ?? "dws" }) : off,
    ]);
    const res = { feishu, dingtalk, items: sortTodos([...feishu.items, ...dingtalk.items]) };
    // 读成功的才落盘：下次打开工作台先显示这份，再在后台刷新（读一遍要十几秒）
    if (feishu.ok || dingtalk.ok) {
      try {
        writeFileAtomic(path.join(this.home, "workbench-cache.json"), JSON.stringify({ at: Date.now(), ...res }));
      } catch {
        /* 缓存写不了不影响使用 */
      }
    }
    return res;
  }

  /** 工作台：在飞书项目里完成 / 回滚子任务、改子任务排期（只有接了飞书项目才能用）；成功后把本地缓存也改成最新的 */
  async workbenchSubtaskUpdate(req: SubtaskUpdate): Promise<SubtaskResult> {
    const fp = this.config.integrations.feishuProject;
    if (!fp) return { ok: false, error: "还没有接入飞书项目" };
    const r = await updateFeishuSubtask(fp, req);
    if (r.child) {
      const cache = this.workbenchTodosCached();
      if (cache) {
        try {
          const items = patchChild(cache.feishu.items as never, req.wid, req.subId, r.child) as unknown as typeof cache.feishu.items;
          const merged = { ...cache, feishu: { ...cache.feishu, items }, items: patchChild(cache.items as never, req.wid, req.subId, r.child) as unknown as typeof cache.items };
          writeFileAtomic(path.join(this.home, "workbench-cache.json"), JSON.stringify(merged));
        } catch {
          /* 缓存没改成只影响下次先显示的内容，刷新后会更新 */
        }
      }
    }
    return r;
  }

  /** 工作台：在飞书项目的某个节点下新增子任务（负责人是当前登录账号）；成功后本地缓存也加上这一条 */
  async workbenchSubtaskCreate(req: { projectKey: string; wid: string; nodeKey: string; name: string }): Promise<SubtaskCreated> {
    const fp = this.config.integrations.feishuProject;
    if (!fp) return { ok: false, error: "还没有接入飞书项目" };
    const r = await createFeishuSubtask(fp, { projectKey: String(req?.projectKey ?? ""), wid: String(req?.wid ?? ""), nodeKey: String(req?.nodeKey ?? ""), name: String(req?.name ?? "") });
    if (r.ok && r.child) {
      const cache = this.workbenchTodosCached();
      if (cache) {
        try {
          const items = addChild(cache.feishu.items as never, req.wid, r.child as never) as unknown as typeof cache.feishu.items;
          const merged = { ...cache, feishu: { ...cache.feishu, items }, items: addChild(cache.items as never, req.wid, r.child as never) as unknown as typeof cache.items };
          writeFileAtomic(path.join(this.home, "workbench-cache.json"), JSON.stringify(merged));
        } catch {
          /* 缓存没改成只影响下次先显示的内容，刷新后会更新 */
        }
      }
    }
    return r;
  }

  /** 需求对应的飞书群（群 id 来自飞书项目的「拉群方式」字段，群名来自 lark-cli；群名读不到不影响） */
  async workItemChat(req: { projectKey?: string; wid: string; url?: string; title?: string; chatId?: string }): Promise<WorkChat> {
    const lc = this.config.channels.larkCli;
    const lark = lc ? { bin: lc.bin, binArgs: lc.binArgs } : undefined;
    // 手动关联过群：直接查这个群，不再看飞书项目里的默认群
    if (typeof req?.chatId === "string" && req.chatId) {
      const id = parseChatRef(req.chatId);
      return id ? inspectChat(lark, id) : { ok: false, error: "群 ID 格式不对，应该是 oc_ 开头的一串字母数字（也可以直接贴群链接）" };
    }
    const fp = this.config.integrations.feishuProject;
    if (!fp) return { ok: false, error: "还没有接入飞书项目" };
    return fetchWorkItemChat(fp, lark, {
      projectKey: typeof req?.projectKey === "string" ? req.projectKey : undefined,
      wid: String(req?.wid ?? ""),
      url: typeof req?.url === "string" ? req.url : undefined,
      title: typeof req?.title === "string" ? req.title : undefined,
    });
  }

  /** 新建一个飞书群（以 lark-cli 当前登录的用户身份）并返回群信息；群 ID 由调用方存到任务上 */
  async workItemChatCreate(req: { name: string; description?: string }): Promise<WorkChat> {
    const lc = this.config.channels.larkCli;
    return createChat(lc ? { bin: lc.bin, binArgs: lc.binArgs } : undefined, { name: String(req?.name ?? ""), description: typeof req?.description === "string" ? req.description : undefined });
  }

  /** 工作台待办：上一次读成功的结果（立即返回，没有就是 null）。只用来先显示，不代替 workbenchTodos */
  workbenchTodosCached(): (Awaited<ReturnType<Backend["workbenchTodos"]>> & { at: number }) | null {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(this.home, "workbench-cache.json"), "utf8"));
      return j && typeof j.at === "number" && j.feishu && j.dingtalk && Array.isArray(j.items) ? j : null;
    } catch {
      return null;
    }
  }

  private market = new PluginMarket();

  /** 插件商店：自带插件 + 已启用的插件源 */
  async pluginFetchUrl(url: string): Promise<{ ok: boolean; entries?: import("../shared/plugins").PluginEntry[]; skipped?: string[]; error?: string }> {
    try {
      return { ok: true, ...(await this.market.fetchPackage(url)) };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  /** 插件仓库（官方 + 用户添加的第三方，存在数据目录里） */
  private _conns?: ConnectionStore;
  /** 连接（XXL-JOB / 数据库 / Redis / 服务器 / 内嵌终端），秘密加密存在数据目录里 */
  get connections(): ConnectionStore {
    return (this._conns ??= new ConnectionStore(this.home, this.host.secrets ?? plainBox));
  }

  private _db?: DbEngine;
  /** 数据库引擎（只读）：按「设置 → 连接」里的数据库连接查询 */
  get db(): DbEngine {
    return (this._db ??= new DbEngine({
      auditFile: path.join(this.home, "db-audit.jsonl"),
      connections: {
        list: () => this.connections.list(),
        get: id => {
          const conn = this.connections.get(id);
          return conn && { conn, secrets: this.connections.secretsOf(id) };
        },
      },
    }));
  }

  private static readonly HOSTS_GITLAB_NAME = "GitLab（来自代码托管设置）";

  /** 「设置 → 代码托管」里配过 GitLab 令牌吗？有的话可以一键建 GitLab 连接（令牌只在主进程里搬，不经过界面） */
  gitlabHostsInfo(): { hasToken: boolean; url: string; exists: boolean } {
    const url = (this.config.gitHosts?.gitlab?.baseURL || "https://gitlab.com").trim().replace(/\/+$/, "");
    return { hasToken: !!this.getSecret("GITLAB_TOKEN") && hostEnabled(this.config.gitHosts, "gitlab"), url, exists: this.connections.list().some(c => c.kind === "gitlab" && c.name === Backend.HOSTS_GITLAB_NAME) };
  }

  connectionFromHosts(): { ok: boolean; conn?: Connection; error?: string } {
    const info = this.gitlabHostsInfo();
    if (!info.hasToken) return { ok: false, error: "「设置 → 代码托管」里还没有填 GitLab 令牌" };
    const exist = this.connections.list().find(c => c.kind === "gitlab" && c.name === Backend.HOSTS_GITLAB_NAME);
    return this.connectionSave({
      id: exist?.id,
      kind: "gitlab",
      name: Backend.HOSTS_GITLAB_NAME,
      env: exist?.env ?? "生产",
      machine: exist?.machine ?? "",
      fields: { ...DEFAULTS.gitlab, ...(exist?.fields ?? {}), url: info.url, authMethod: "token" },
      secrets: { token: this.getSecret("GITLAB_TOKEN") },
    });
  }

  connectionList(): Connection[] {
    return this.connections.list();
  }

  /** 打开编辑框时回显已保存的密码（框里默认是圆点，点眼睛才能看见） */
  connectionSecrets(id: string): Record<string, string> {
    return this.connections.revealSecrets(String(id));
  }

  connectionSave(input: ConnectionInput): { ok: boolean; conn?: Connection; error?: string } {
    try {
      const conn = this.connections.save(input);
      if (input.id) {
        this._pluginHost?.forgetConnection(input.id);
        void this._db?.closeConnection(input.id);
      }
      this.host.send("connections:changed", null);
      return { ok: true, conn };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  connectionRemove(id: string): { ok: boolean; error?: string } {
    const r = this.connections.remove(id);
    if (r.ok) {
      this._pluginHost?.forgetConnection(id);
      void this._db?.closeConnection(id);
      this.host.send("connections:changed", null);
      return { ok: true };
    }
    return { ok: false, error: r.usedBy ? `还有内嵌终端连接在用它：${r.usedBy.join("、")}，先改掉那边再删` : "这个连接已经不存在了" };
  }

  connectionToggle(id: string, enabled: boolean): { ok: boolean; error?: string } {
    try {
      this.connections.setEnabled(id, enabled);
      if (!enabled) {
        this._pluginHost?.forgetConnection(id);
        void this._db?.closeConnection(id);
      }
      this.host.send("connections:changed", null);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  /** 测试连接：用界面上填的内容，秘密留空时用已保存的 */
  connectionTest(input: ConnectionInput): Promise<ConnTestResult> {
    const saved = input.id ? this.connections.secretsOf(input.id) : {};
    return testConnection(input, saved, {
      serverFields: id => this.connections.get(id)?.fields,
      dbLogin: (fields, secrets) => this.db.probe({ fields } as never, secrets),
    });
  }

  private _sls?: SlsService;
  /** 日志查询（阿里云 SLS）：AccessKey 只在主进程里用 */
  get sls(): SlsService {
    return (this._sls ??= new SlsService(() => this.connections));
  }
  slsProjects(connId: string) {
    return this.sls.projects(String(connId));
  }
  slsLogstores(connId: string, project?: string) {
    return this.sls.logstores(String(connId), project ? String(project) : undefined);
  }
  slsQuery(req: SlsQueryReq) {
    return this.sls.query({ ...req, connId: String(req.connId) });
  }

  private _repos?: PluginRepos;
  get pluginRepos(): PluginRepos {
    // 起步预置官方仓库和 DBX 仓库；之后和别的仓库一样随便停用、删除。
    // HARNESS_DBX_CATALOG / HARNESS_OFFICIAL_REPO（填 none 表示不预置）只在测试里用，让它们不联网
    const off = process.env.HARNESS_OFFICIAL_REPO;
    return (this._repos ??= new PluginRepos(path.join(this.home, "plugin-repos.json"), seedRepos(process.env.HARNESS_DBX_CATALOG || DBX_CATALOG_URL, off === "none" ? null : off || OFFICIAL_REPO_URL)));
  }

  pluginRepoList(): PluginRepo[] {
    return this.pluginRepos.list();
  }

  async pluginRepoAdd(input: { id?: string; name?: string; url: string }): Promise<{ ok: boolean; error?: string }> {
    try {
      this.pluginRepos.add(input);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  /** 测试一个仓库地址：真的去读一次它的插件目录（不保存、不进缓存），成功给出插件数和几个名字，失败给原因 */
  async pluginRepoTest(input: { name?: string; url: string }): Promise<{ ok: boolean; count?: number; names?: string[]; error?: string }> {
    try {
      const url = checkRepoUrl(String(input.url ?? ""));
      const got = await this.dbx.testRepo({ id: "test", name: String(input.name ?? "").trim() || "测试", url, enabled: true });
      return { ok: true, count: got.entries.length, names: got.entries.slice(0, 5).map(e => e.name) };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  pluginRepoRemove(id: string): { ok: boolean; error?: string } {
    try {
      return this.pluginRepos.remove(id) ? { ok: true } : { ok: false, error: "没有这个仓库" };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  pluginRepoToggle(id: string, enabled: boolean): { ok: boolean; error?: string } {
    try {
      this.pluginRepos.setEnabled(id, enabled);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  /** 装本地选的 / 拖进来的 .dbxp 包 */
  async pluginInstallPackage(bytes: Uint8Array): Promise<{ ok: boolean; id?: string; name?: string; version?: string; error?: string }> {
    try {
      await this._pluginHost?.stopAll(); // 覆盖安装时后台程序可能正占着文件
      return { ok: true, ...this.dbx.installPackage(Buffer.from(bytes)) };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  async pluginInstallUrl(url: string): Promise<{ ok: boolean; id?: string; name?: string; version?: string; error?: string }> {
    try {
      await this._pluginHost?.stopAll();
      return { ok: true, ...(await this.dbx.installUrl(url)) };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  pluginDir(): string {
    return this.dbx.pluginDir;
  }

  private _dbx?: DbxBridge;
  private get dbx(): DbxBridge {
    return (this._dbx ??= new DbxBridge(fetch, { repos: () => this.pluginRepos.extra(), localDir: process.env.HARNESS_PLUGINS_DIR || path.join(this.home, "plugins"), catalogUrl: process.env.HARNESS_DBX_CATALOG || undefined, dataDir: process.env.HARNESS_DBX_DIR || undefined, mcp: process.env.HARNESS_DBX_MCP ? { command: process.env.HARNESS_DBX_MCP, args: [] } : undefined }));
  }

  /** 插件商店：已启用的各个仓库里的插件（.dbxp），并带上本机 DBX 的情况。技能 / MCP / 规则 / 动作不是插件，在各自的设置页里管理 */
  async pluginMarket(refresh = false): Promise<MarketResult> {
    const r: MarketResult = { entries: [], errors: [], dbx: this.dbx.info() };
    const rep = await this.dbx.catalogReport(refresh);
    r.entries = rep.entries;
    r.errors.push(...rep.errors);
    // 别家的插件（DSH、Codex、Claude）也放进「已安装」这张表里，界面不用分开处理
    r.dbx!.local = { ...r.dbx!.local, ...this.dsh.localInfo(), ...this.bundleLocalInfo() };
    return r;
  }

  /** 已装的插件包（Codex / Claude）：从配置里的安装记录读 */
  private bundleLocalInfo(): Record<string, LocalPluginInfo> {
    const out: Record<string, LocalPluginInfo> = {};
    let cfg: Record<string, any>;
    try {
      cfg = this.readConfigObj();
    } catch {
      return out;
    }
    const all = installedOf(cfg);
    for (const [id, rec] of Object.entries(all)) {
      if (rec.kind !== "bundle") continue;
      const parts = { skills: 0, mcp: 0, actions: 0, rules: 0 };
      for (const m of rec.members ?? []) {
        const k = all[m]?.kind;
        if (k === "skill") parts.skills++;
        else if (k === "mcp") parts.mcp++;
        else if (k === "action") parts.actions++;
        else if (k === "rule") parts.rules++;
      }
      out[id] = { version: rec.version ?? "", name: rec.name, ecosystem: rec.ecosystem, summary: `已装进本软件：${partsText(parts)}（可到对应的设置页里单独开关或删除）`, ui: false, backend: false, permissions: [], kinds: ["bundle"], tools: 0 };
    }
    return out;
  }

  private _dsh?: DshPlugins;
  /** DSH 插件：安装和运行（装在 <数据目录>/dsh） */
  get dsh(): DshPlugins {
    return (this._dsh ??= new DshPlugins({ dir: process.env.HARNESS_DSH_DIR || path.join(this.home, "dsh"), consentFile: path.join(this.home, "dsh-consent.json") }));
  }

  /** 装一个 Codex / Claude 插件包：把里面的技能、MCP、动作、规则拆开写进本软件的配置 */
  private async installBundle(id: string): Promise<{ version?: string; note?: string }> {
    const entry = await this.dbx.findEntry(id);
    if (!entry || entry.install.kind !== "bundle") throw new Error("插件目录里没有这个插件");
    const got = await this.dbx.loadItems(id);
    if (!got?.items.length) throw new Error(`这个插件包里没有本软件能用的内容（技能、MCP、命令、规则）${got?.notes.length ? `：${got.notes.slice(0, 2).join("；")}` : ""}`);
    const items = got.items;
    const cfg = this.readConfigObj();
    const prev = installedOf(cfg)[id];
    const members: string[] = [];
    const notes: string[] = [...got.notes];
    const skills: Array<{ it: PluginEntry }> = [];
    for (const it of items) {
      const ins = it.install;
      if (ins.kind === "dbx" || ins.kind === "dsh" || ins.kind === "bundle") continue;
      if (ins.kind === "skill" && !installedOf(cfg)[it.key] && fs.existsSync(path.join(this.skillsDir, ins.name))) {
        notes.push(`技能「${ins.name}」本地已有同名的，没覆盖`);
        continue;
      }
      applyInstall(cfg, it);
      members.push(it.key);
      if (ins.kind === "skill") skills.push({ it });
    }
    if (!members.length) throw new Error(notes.join("；") || "没有可以装的内容");
    // 更新：新版本里没有了的旧内容一并清掉
    for (const old of prev?.members ?? []) {
      if (members.includes(old)) continue;
      const r = applyUninstall(cfg, old);
      if (r?.kind === "skill") this.removeSkillDir(r.ref);
    }
    cfg.plugins.installed[id] = { kind: "bundle", name: entry.name, version: entry.version, ref: id, at: Date.now(), members, ecosystem: entry.ecosystem };
    const saved = this.saveConfig(JSON.stringify(cfg, null, 2));
    if (!saved.ok) throw new Error(saved.error ?? "写入配置失败");
    for (const { it } of skills) {
      const ins = it.install as Extract<PluginEntry["install"], { kind: "skill" }>;
      const w = this.saveSkill({ name: ins.name, description: ins.description, content: ins.content });
      if (!w.ok) throw new Error(w.error);
      const failed = await this.downloadSkillFiles(path.join(this.skillsDir, ins.name), ins.files ?? []);
      if (failed.length) notes.push(`技能「${ins.name}」有 ${failed.length} 个附带文件没下载下来`);
    }
    return { version: entry.version, note: notes.length ? notes.join("；") : undefined };
  }

  private removeSkillDir(name: string): void {
    const root = path.resolve(this.skillsDir);
    const dir = path.resolve(root, name);
    if (dir.startsWith(root + path.sep)) fs.rmSync(dir, { recursive: true, force: true });
  }

  private uninstallBundle(id: string): boolean {
    const cfg = this.readConfigObj();
    const rec = installedOf(cfg)[id];
    if (!rec || rec.kind !== "bundle") return false;
    for (const m of rec.members ?? []) {
      const r = applyUninstall(cfg, m);
      if (r?.kind === "skill") this.removeSkillDir(r.ref);
    }
    delete cfg.plugins.installed[id];
    const saved = this.saveConfig(JSON.stringify(cfg, null, 2));
    if (!saved.ok) throw new Error(saved.error ?? "写入配置失败");
    return true;
  }

  // ───────── 技能 / MCP / 规则 / 动作的「推荐」和「从 GitHub 导入」（不是插件，各在自己的设置页里用） ─────────

  private resourceEntries = new Map<string, PluginEntry>();
  private resourceScans = new Map<string, { at: number; entries: PluginEntry[]; skipped: string[] }>();

  /** 这一项现在是不是还在配置里（用户在页面里删掉后，安装记录还在，所以要看实际有没有） */
  private resourcePresent(cfg: Record<string, any>, rec: { kind: string; ref: string }): boolean {
    if (rec.kind === "mcp") return !!cfg.mcpServers?.[rec.ref];
    if (rec.kind === "action") return (cfg.actions ?? []).some((a: any) => a.id === rec.ref);
    if (rec.kind === "rule") return (cfg.rules?.items ?? []).some((r: any) => r.id === rec.ref);
    return fs.existsSync(path.join(this.skillsDir, rec.ref));
  }

  private toResourceItems(entries: PluginEntry[]): ResourceItem[] {
    const cfg = this.readConfigObj();
    const out: ResourceItem[] = [];
    for (const e of entries) {
      if (e.kind === "dbx" || e.kind === "dsh" || e.kind === "bundle") continue;
      this.resourceEntries.set(e.key, e);
      const rec = installedOf(cfg)[e.key];
      out.push({
        key: e.key,
        kind: e.kind,
        name: e.name,
        description: e.description,
        author: e.author,
        tags: e.tags,
        source: e.source,
        homepage: e.homepage,
        note: e.install.kind === "mcp" ? e.install.note : undefined,
        added: !!rec && this.resourcePresent(cfg, rec),
      });
    }
    return out;
  }

  private recCache: Record<string, { at: number; repos: RecRepo[] }> | undefined;
  private recInflight = new Map<string, Promise<{ at: number; repos: RecRepo[] }>>();
  private get recFile() {
    return path.join(this.home, "recommend-cache.json");
  }
  private recLoad() {
    if (!this.recCache) {
      try {
        const j = JSON.parse(fs.readFileSync(this.recFile, "utf8"));
        this.recCache = j && typeof j === "object" ? j : {};
      } catch {
        this.recCache = {};
      }
    }
    return this.recCache!;
  }

  /**
   * 推荐：去 GitHub 按星标排行取这一类最高的 6 个仓库（不再是写死的列表）。
   * 结果缓存 12 小时（落盘，重启还在）；拉不到时先用旧缓存，没有缓存才报错。refresh = 强制重新拉。
   * 每一项是一个仓库；点「添加」时再去扫描它里面具体有什么（resourceScan），勾选后添加。
   */
  async resourceRecommended(kind: string, refresh = false): Promise<ResourceRec> {
    if (!isRecKind(kind)) return { ok: false, items: [], error: `不支持的类型：${kind}` };
    const cache = this.recLoad();
    const hit = cache[kind];
    const toItems = (repos: RecRepo[]): ResourceItem[] =>
      repos.map(r => ({ key: `rec:${r.full}`, kind, name: r.full, description: r.description || "（仓库没有写简介）", author: r.full.split("/")[0], tags: r.topics.slice(0, 4), source: "GitHub 星标榜", homepage: r.url, added: false, stars: r.stars }));
    if (hit && !refresh && Date.now() - hit.at < 12 * 3600_000) return { ok: true, items: toItems(hit.repos), at: hit.at };
    let p = this.recInflight.get(kind);
    if (!p) {
      p = topRepos(fetch, kind).then(repos => ({ at: Date.now(), repos }));
      this.recInflight.set(kind, p);
      void p.finally(() => this.recInflight.delete(kind)).catch(() => {});
    }
    try {
      const fresh = await p;
      if (fresh.repos.length) {
        cache[kind] = fresh;
        try {
          writeFileAtomic(this.recFile, JSON.stringify(cache));
        } catch {
          /* 缓存写不了不影响使用 */
        }
      }
      return { ok: true, items: toItems(fresh.repos), at: fresh.at };
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      if (hit) return { ok: true, items: toItems(hit.repos), stale: true, error, at: hit.at };
      return { ok: false, items: [], error };
    }
  }

  /** 从 GitHub 仓库（链接或 owner/repo）或资源文件的直链里找技能 / MCP / 动作 / 规则；一次扫描的结果缓存 10 分钟 */
  async resourceScan(input: string, kind?: string): Promise<ResourceScan> {
    try {
      const raw = String(input ?? "").trim();
      if (!raw) return { ok: false, error: "请填 GitHub 仓库链接（或 owner/repo）" };
      const cacheKey = kind === "mcp" ? `${raw}|mcp` : raw;
      const hit = this.resourceScans.get(cacheKey);
      if (hit && Date.now() - hit.at < 10 * 60_000) return { ok: true, items: this.toResourceItems(hit.entries), skipped: hit.skipped };
      const gh = parseGithubUrl(raw);
      let got: { entries: PluginEntry[]; skipped: string[] };
      if (gh) {
        const name = `${gh.owner}/${gh.repo}${gh.dir ? `/${gh.dir}` : ""}`;
        let found: { entries: PluginEntry[]; skipped: string[] } | undefined;
        let failure: unknown;
        try {
          found = await importGithubRepo(fetch, gh, name, () => {
            throw new Error("这是 DBX 插件目录，里面是插件不是技能 / MCP，请到「插件中心 → 设置 → 插件仓库」里添加");
          });
        } catch (e) {
          failure = e;
        }
        // 大多数 MCP 项目没有 .mcp.json，只在 README 里贴一段配置：找 MCP 时再看一眼 README
        if (kind === "mcp" && !gh.dir && !found?.entries.some(e => e.kind === "mcp")) {
          try {
            const md = await fetchReadme(fetch, `${gh.owner}/${gh.repo}`);
            const extra = parseMarketplace(mcpRawFromReadme(gh.owner, gh.repo, md), name).entries;
            if (extra.length) {
              found = { entries: [...(found?.entries ?? []), ...extra], skipped: found?.skipped ?? [] };
              failure = undefined;
            }
          } catch {
            /* README 读不到就按原来的结果走 */
          }
        }
        if (!found) throw failure;
        got = found;
      } else {
        const url = checkRepoUrl(raw);
        const res = await fetch(url, { signal: AbortSignal.timeout(20_000), headers: { accept: "application/json" } });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const text = await res.text();
        if (text.length > 2_000_000) throw new Error("文件太大（超过 2MB）");
        let json: unknown;
        try {
          json = JSON.parse(text);
        } catch {
          throw new Error("这个地址返回的不是 JSON 文件。请填 GitHub 仓库链接，或资源文件本身的直链");
        }
        const host = new URL(url).host;
        const p = parseMarketplace(json, host);
        got = { entries: p.entries, skipped: p.skipped };
      }
      this.resourceScans.set(cacheKey, { at: Date.now(), ...got });
      return { ok: true, items: this.toResourceItems(got.entries), skipped: got.skipped };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  /** 本机来源的技能：条目 key → 技能所在的本机文件夹（添加时把附带文件拷过来） */
  private localSkillDirs = new Map<string, string>();

  private fromLocal(scan: LocalScan, source: string): ResourceScan {
    const p = parseMarketplace(scan.raw, source);
    for (const e of p.entries) {
      const dir = scan.skillDirs.get(e.id);
      if (dir) this.localSkillDirs.set(e.key, dir);
    }
    return { ok: true, items: this.toResourceItems(p.entries), skipped: [...scan.notes, ...p.skipped] };
  }

  /** 「加载」：用户选一个本机文件夹，在里面找技能 / MCP / 动作 / 规则 */
  async resourceScanLocal(dir: string): Promise<ResourceScan> {
    try {
      const d = String(dir ?? "").trim();
      if (!d) return { ok: false, error: "请选择一个文件夹" };
      return this.fromLocal(await scanLocalFolder(d), `本机:${d}`);
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  /** 「设置 → 模型」里添加过账号的平台（Cursor / Claude Code / Codex） */
  private configuredPlatforms(): Set<PlatformId> {
    const out = new Set<PlatformId>();
    for (const c of Object.values(this.config.providers) as any[]) {
      if (c?.type === "cursor-sdk") out.add("cursor");
      else if (c?.type === "cli") {
        const cmd = String(c.command ?? "").toLowerCase();
        if (c.preset === "codex" || /codex/.test(cmd)) out.add("codex");
        else if (c.preset === "claude-code" || /claude/.test(cmd)) out.add("claude");
        else if (c.preset === "cursor-cli" || /cursor/.test(cmd)) out.add("cursor");
      }
    }
    return out;
  }

  /** 「同步」能选的平台：哪些添加过账号、本机上有没有它的目录 */
  resourceSyncPlatforms(): PlatformInfo[] {
    const have = this.configuredPlatforms();
    return PLATFORM_IDS.map(id => ({ id, name: PLATFORM_NAME[id], configured: have.has(id), found: platformFound(id) }));
  }

  /** 「同步」：列出这个平台在本机已经有的技能 / MCP / 动作 / 规则，让用户挑着同步过来 */
  async resourceSyncScan(id: string): Promise<ResourceScan> {
    try {
      if (!(PLATFORM_IDS as string[]).includes(id)) return { ok: false, error: "不认识这个平台" };
      return this.fromLocal(await scanPlatform(id as PlatformId), `同步:${PLATFORM_NAME[id as PlatformId]}`);
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  private readConfigObj(): Record<string, any> {
    return JSON.parse(fs.readFileSync(this.configFile, "utf8").replace(/^\uFEFF/, "") || "{}");
  }

  /** 添加一项推荐 / 导入的技能、MCP、动作、规则：写进本软件的配置（技能同时写 SKILL.md） */
  async resourceAdd(key: string): Promise<{ ok: boolean; error?: string }> {
    try {
      const entry = this.resourceEntries.get(key);
      if (!entry) return { ok: false, error: "找不到这一项了，请重新扫描一次" };
      if (entry.install.kind === "dbx" || entry.install.kind === "dsh" || entry.install.kind === "bundle") return { ok: false, error: "这是插件，请到插件中心安装" };
      const cfg = this.readConfigObj();
      const ins = entry.install;
      if (ins.kind === "skill" && !installedOf(cfg)[key] && fs.existsSync(path.join(this.skillsDir, ins.name))) {
        return { ok: false, error: `已经有一个叫「${ins.name}」的技能了，先把它删掉或改名，免得被覆盖` };
      }
      applyInstall(cfg, entry);
      const saved = this.saveConfig(JSON.stringify(cfg, null, 2));
      if (!saved.ok) return { ok: false, error: saved.error ?? "写入配置失败" };
      if (ins.kind === "skill") {
        const w = this.saveSkill({ name: ins.name, description: ins.description, content: ins.content });
        if (!w.ok) return { ok: false, error: w.error };
        const localDir = this.localSkillDirs.get(key);
        const skipped = localDir ? copySkillFiles(localDir, path.join(this.skillsDir, ins.name)) : await this.downloadSkillFiles(path.join(this.skillsDir, ins.name), ins.files ?? []);
        if (skipped.length) return { ok: true, error: `技能已添加，但有 ${skipped.length} 个附带文件没${localDir ? "拷" : "下载"}过来：${skipped.slice(0, 3).join("、")}` };
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  /** 把技能文件夹里的附带文件（脚本、参考资料）下载到技能目录；返回没下下来的文件。每个最大 1MB，总共最多 8MB */
  private async downloadSkillFiles(dir: string, files: Array<{ path: string; url: string }>): Promise<string[]> {
    const failed: string[] = [];
    let total = 0;
    const root = path.resolve(dir);
    for (const f of files) {
      try {
        const target = path.resolve(root, f.path);
        if (!target.startsWith(root + path.sep)) throw new Error("路径不安全");
        let res = await fetch(f.url, { signal: AbortSignal.timeout(20_000) }).catch(() => undefined);
        if (!res?.ok) {
          // raw.githubusercontent.com 连不上时换 jsDelivr 的镜像：raw.../owner/repo/ref/path → cdn.jsdelivr.net/gh/owner/repo@ref/path
          const m = /^https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)\/(.+)$/.exec(f.url);
          res = m ? await fetch(`https://cdn.jsdelivr.net/gh/${m[1]}/${m[2]}@${m[3]}/${m[4]}`, { signal: AbortSignal.timeout(20_000) }) : res;
        }
        if (!res?.ok) throw new Error(`HTTP ${res?.status ?? "连不上"}`);
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length > 1_000_000 || (total += buf.length) > 8_000_000) throw new Error("文件太大");
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, buf);
      } catch {
        failed.push(f.path);
      }
    }
    return failed;
  }

  private _pluginHost?: PluginHost;
  /** 插件运行时：界面文件服务 + 后台程序管理 */
  get pluginHost(): PluginHost {
    return (this._pluginHost ??= new PluginHost({
      localDir: process.env.HARNESS_PLUGINS_DIR || path.join(this.home, "plugins"),
      dataRoot: path.join(this.home, "plugin-data"),
      consentFile: path.join(this.home, "plugin-consent.json"),
      grantsFile: path.join(this.home, "plugin-db-grants.json"),
      scopeSource: () => {
        let config: unknown = {};
        try {
          config = JSON.parse(fs.readFileSync(path.join(this.home, "harness.config.json"), "utf8").replace(/^\uFEFF/, ""));
        } catch {
          /* 没有配置文件就按默认 */
        }
        const td = (config as { traceDir?: unknown } | null)?.traceDir;
        return { traceDir: path.resolve(this.home, typeof td === "string" && td ? td : ".traces"), config };
      },
      db: this.db,
      clipboard: this.host.clipboard,
      // 仅自动化测试用：让后台程序可以是一段脚本（正式插件都是原生程序）
      launch: process.env.HARNESS_PLUGIN_SCRIPT_HOST ? exe => ({ command: process.execPath, args: [exe], env: { ELECTRON_RUN_AS_NODE: "1" } }) : undefined,
      onEvent: (id, method, params) => this.host.send("pluginhost:event", { id, method, params }),
      onBinary: (id, channel, data) => this.host.send("pluginhost:binary", { id, channel, data }),
      connections: {
        list: kind => this.connections.list().filter(c => c.kind === kind),
        get: id => {
          const conn = this.connections.get(id);
          return conn && { conn, secrets: this.connections.secretsOf(id) };
        },
      },
    }));
  }

  private _pluginAi?: PluginAi;
  /** 让 AI 使用已装插件的工具（开关记在 plugin-ai.json） */
  get pluginAi(): PluginAi {
    return (this._pluginAi ??= new PluginAi(() => this.aiHost, path.join(this.home, "plugin-ai.json")));
  }

  /** AI 能用的插件来自两处：DBX 插件（PluginHost）和 DSH 插件（DshPlugins），按 id 前缀分流 */
  private aiHost: AiHost = {
    aiPlugins: () => [...this.pluginHost.aiPlugins(), ...this.dsh.aiPlugins()],
    aiTools: id => (id.startsWith("dsh:") ? this.dsh.aiTools(id) : this.pluginHost.aiTools(id)),
    aiCall: (id, tool, args, conn, timeoutMs) => (id.startsWith("dsh:") ? this.dsh.aiCall(id, tool, args, conn, timeoutMs) : this.pluginHost.aiCall(id, tool, args, conn, timeoutMs)),
  };

  /** 交给 Runtime 的：用到时才建插件运行时，没开 AI 使用时什么都不做 */
  private pluginAiExtra = {
    tools: () => this.pluginAi.tools(),
    prepare: () => this.pluginAi.prepare(),
    readTools: () => this.sls.tools(),
    connections: () =>
      this.connections.list().map(c => ({
        name: c.name,
        kind: c.kind,
        ...(c.env ? { env: c.env } : {}),
        ...(c.machine ? { machine: c.machine } : {}),
        enabled: c.enabled,
        ...(c.note ? { note: c.note } : {}),
      })),
  };

  pluginAiList(): Promise<import("../shared/pluginhost").PluginAiInfo[]> {
    return this.pluginAi.list();
  }

  pluginAiSet(id: string, on: boolean): void {
    this.pluginAi.setEnabled(String(id), !!on);
  }

  /** 连接类插件可选的连接 */
  pluginConnections(id: string): import("../shared/pluginhost").PluginConn[] {
    return this.pluginHost.connectionsFor(id);
  }

  pluginUiList(): UiPlugin[] {
    return this.pluginHost.list();
  }

  /** 首页「今日待办」：读「待办 Todo」插件的数据（用它自己的后台程序，和打开插件看到的是同一份） */
  async homeTodos(): Promise<HomeTodosDTO> {
    const p = this.pluginHost.list().find(x => x.id.toLowerCase() === TODO_PLUGIN_ID);
    if (!p) return { state: "none", items: [] };
    if (!p.trusted) return { state: "untrusted", items: [] };
    const r = await this.pluginHost.request(p.id, "backend.invoke", { method: "todos/load", params: {}, timeoutMs: 15_000 });
    if (!r.ok) return { state: "error", items: [], error: r.error };
    return { state: "ok", items: pickTodayTodos((r.result as { data?: unknown } | null)?.data) };
  }

  pluginTrust(id: string, grants?: string[]): boolean {
    if (isForeignId(id)) return this.dsh.trust(id);
    return this.pluginHost.trust(id, Array.isArray(grants) ? grants.map(String) : undefined);
  }

  /** 数据库页（工作台）：界面调用都走这里，异常变成 {ok:false}，不让它穿过进程边界 */
  async dbCall<T>(fn: (db: DbEngine) => Promise<T>): Promise<import("../shared/db").DbResp<T>> {
    try {
      return { ok: true, data: await fn(this.db) };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e), code: (e as { code?: string })?.code };
    }
  }

  /** 数据库类插件：能选的数据库连接，和已授权的 */
  pluginDbAccess(id: string): import("../shared/pluginhost").PluginDbAccess {
    return this.pluginHost.dbAccess(id);
  }

  pluginSetGrants(id: string, ids: string[]): void {
    this.pluginHost.setGrants(id, Array.isArray(ids) ? ids.map(String) : []);
  }

  pluginRequest(id: string, method: string, params: unknown, scope?: unknown): Promise<PluginReply> {
    return this.pluginHost.request(id, method, params, scope);
  }

  /** 直接把目录里的插件装到本软件的插件目录（下载 + 校验 + 解压），不需要 DBX */
  async pluginInstall(id: string): Promise<{ ok: boolean; version?: string; note?: string; error?: string }> {
    try {
      if (isForeignId(id)) {
        if (id.startsWith("dsh:")) {
          const e = await this.dbx.findEntry(id);
          if (!e) throw new Error("插件目录里没有这个插件");
          this.pluginAi.forget(id);
          const version = await this.dsh.install(e);
          return { ok: true, version, note: this.dsh.noteOf(id) };
        }
        return { ok: true, ...(await this.installBundle(id)) };
      }
      await this._pluginHost?.stop(id); // 更新时先停掉后台程序，不然文件被占用
      return { ok: true, version: await this.dbx.install(id) };
    } catch (e) {
      return { ok: false, error: netError(e) };
    }
  }

  async pluginUninstall(id: string): Promise<{ ok: boolean; error?: string }> {
    try {
      if (isForeignId(id)) {
        const done = id.startsWith("dsh:") ? await this.dsh.uninstall(id) : this.uninstallBundle(id);
        if (done) this.pluginAi.forget(id, true);
        return done ? { ok: true } : { ok: false, error: "本软件里没有装这个插件" };
      }
      // 先挂上「卸载中」，再停后台：界面里的定时请求会把刚停掉的后台又拉起来，Windows 上它占着目录就删不掉
      this._pluginHost?.beginRemove(id);
      try {
        await this._pluginHost?.stop(id);
        return (await this.dbx.uninstallAsync(id)) ? { ok: true } : { ok: false, error: "本软件里没有装这个插件" };
      } finally {
        this._pluginHost?.endRemove(id);
      }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  feishuSpaces() {
    return feishuProjectSpaces(this.config.integrations.feishuProject ?? { bin: "meegle" });
  }

  async listTools(): Promise<ToolInfo[]> {
    await this.rt.prepare().catch(() => {});
    return this.rt.tools.map(t => ({ name: t.name, desc: t.description.split(/\r?\n/)[0].slice(0, 120), risk: t.risk }));
  }

  // ───────────── MCP / 技能 / 规则 ─────────────

  async mcpStatus(): Promise<McpServerDTO[]> {
    await this.mcp.ensure(50); // 只负责启动连接，不等连完；界面轮询状态
    return this.mcpDto();
  }

  async mcpReconnect(name: string): Promise<McpServerDTO[]> {
    void this.mcp.reconnect(name);
    await new Promise(r => setTimeout(r, 50));
    return this.mcpDto();
  }

  private mcpDto(): McpServerDTO[] {
    return this.mcp.status().map(s => ({
      name: s.name,
      state: s.state,
      error: s.error,
      transport: s.transport,
      target: s.target,
      tools: s.tools.map(t => ({ name: t.name, desc: t.description.split(/\r?\n/)[0].slice(0, 160), risk: t.risk, enabled: t.enabled })),
    }));
  }

  private get workspaceDir(): string {
    return this.resolve(this.config.workspace);
  }

  private get skillsDir(): string {
    return path.join(this.home, "skills");
  }

  listSkills(): SkillDTO[] {
    const home = path.resolve(this.skillsDir).toLowerCase();
    return this.rt.allSkills(this.workspaceDir).map(s => ({
      name: s.name,
      description: s.description,
      source: s.source,
      dir: s.dir,
      enabled: s.enabled,
      editable: s.source === "app" && path.resolve(s.dir).toLowerCase().startsWith(home),
    }));
  }

  readSkill(name: string): { ok: boolean; content?: string; error?: string } {
    const s = this.rt.allSkills(this.workspaceDir).find(x => x.name === name);
    if (!s) return { ok: false, error: "找不到该技能" };
    return { ok: true, content: fs.readFileSync(s.file, "utf8") };
  }

  saveSkill(req: { name: string; description: string; content: string }): { ok: boolean; error?: string } {
    const name = String(req.name ?? "").trim();
    if (!SKILL_NAME.test(name)) return { ok: false, error: "技能名只能包含字母、数字、短横线和下划线，且不超过 64 个字符" };
    const desc = String(req.description ?? "").replace(/\r?\n/g, " ").trim();
    const body = String(req.content ?? "").trim();
    if (!body) return { ok: false, error: "技能内容不能为空" };
    const dir = path.join(this.skillsDir, name);
    fs.mkdirSync(dir, { recursive: true });
    writeFileAtomic(path.join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: ${JSON.stringify(desc)}\n---\n${body}\n`);
    return { ok: true };
  }

  deleteSkill(name: string): { ok: boolean; error?: string } {
    const s = this.listSkills().find(x => x.name === name);
    if (!s?.editable) return { ok: false, error: "只能删除在这里新建的技能" };
    fs.rmSync(s.dir, { recursive: true, force: true });
    return { ok: true };
  }

  rulesPreview(): RuleFileDTO[] {
    if (!this.config.rules.useProjectFiles) return [];
    return loadProjectRules(this.workspaceDir).map(f => ({ file: f.file, title: f.title, kind: f.kind, description: f.description, chars: f.chars }));
  }

  private modelCache?: Record<string, { at: number; res: KeyProbeDTO }>;
  private modelInflight = new Map<string, Promise<KeyProbeDTO>>();
  private static MODEL_TTL = 10 * 60_000;

  private modelCacheFile(): string {
    return path.join(this.home, "models-cache.json");
  }

  private loadModelCache(): Record<string, { at: number; res: KeyProbeDTO }> {
    if (!this.modelCache) {
      try {
        this.modelCache = JSON.parse(fs.readFileSync(this.modelCacheFile(), "utf8"));
      } catch {
        this.modelCache = {};
      }
    }
    return this.modelCache!;
  }

  /**
   * 某个 provider 的可选模型：先看缓存（内存 + 磁盘，Key 变了自动失效），过期或 refresh 才联网；
   * 同一 provider 的并发请求合并成一次；只取模型，不查账号信息。
   */
  providerModels(name: string, opts: { refresh?: boolean; cacheOnly?: boolean } = {}): Promise<KeyProbeDTO> {
    const c: any = this.config.providers[name];
    if (!c) return Promise.resolve({ ok: false, error: `未知 provider：${name}` });
    // 版本段（v3）：Google 改 ACP 后列表口径变了，旧缓存自动失效
    const key = [
      name,
      c.type,
      "v3",
      c.baseURL ?? "",
      c.command ?? "",
      createHash("sha1")
        .update(String(c.apiKey ?? ""))
        .digest("hex")
        .slice(0, 12),
    ].join("|");
    const cache = this.loadModelCache();
    const hit = cache[key];
    const withPricing = (res: KeyProbeDTO): KeyProbeDTO => (res.models?.length ? { ...res, pricing: pricingForModels(c.type, res.models) } : res);
    if (opts.cacheOnly) return Promise.resolve(hit ? { ...withPricing(hit.res), cached: true, at: hit.at } : { ok: false, cached: true });
    if (hit && !opts.refresh && Date.now() - hit.at < Backend.MODEL_TTL) return Promise.resolve({ ...withPricing(hit.res), cached: true, at: hit.at });
    const running = this.modelInflight.get(key);
    if (running) return running;
    const p = probeKey({ type: c.type, baseURL: c.baseURL, apiKey: c.apiKey, command: c.command, skipUser: true })
      .then((r): KeyProbeDTO => {
        const at = Date.now();
        if (r.ok && r.models?.length) {
          cache[key] = { at, res: { ok: true, models: r.models, labels: r.labels, ...(r.pricing ? { pricing: r.pricing } : {}) } };
          try {
            writeFileAtomic(this.modelCacheFile(), JSON.stringify(cache));
          } catch {
            /* 缓存写不进去不影响使用 */
          }
          return { ...r, at };
        }
        // 联网失败但手上有旧列表：继续给旧的（标明是缓存），比报错有用
        return hit ? { ...withPricing(hit.res), cached: true, at: hit.at } : r;
      })
      .finally(() => this.modelInflight.delete(key));
    this.modelInflight.set(key, p);
    return p;
  }

  // ───────────── API Key（.env）与模型列表 ─────────────

  private static ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

  getSecret(name: string): string {
    return Backend.ENV_NAME.test(name) ? (process.env[name] ?? "") : "";
  }

  setSecret(name: string, value: string): { ok: boolean; error?: string } {
    if (!Backend.ENV_NAME.test(name)) return { ok: false, error: `非法变量名：${name}` };
    if (/[\r\n"'\\]/.test(value)) return { ok: false, error: "Key 里不能包含换行、引号或反斜杠" };
    const file = path.join(this.home, ".env");
    const lines = fs.existsSync(file) ? fs.readFileSync(file, "utf8").split(/\r?\n/) : [];
    while (lines.length && lines[lines.length - 1].trim() === "") lines.pop();
    const line = `${name}=${/[\s#]/.test(value) ? `"${value}"` : value}`;
    const re = new RegExp(`^\\s*(export\\s+)?${name}\\s*=`);
    const i = lines.findIndex(l => re.test(l));
    if (i >= 0) lines[i] = line;
    else lines.push(line);
    fs.writeFileSync(file, lines.join("\n") + "\n", "utf8");
    process.env[name] = value;
    this.reload();
    return { ok: true };
  }

  /** 按厂商记住的 API Key 列表（provider-accounts.json） */
  private accountsFile(): string {
    return path.join(this.home, "provider-accounts.json");
  }

  listProviderAccounts(type: string, baseURL?: string) {
    return listAccounts(this.accountsFile(), vendorKey(type, baseURL));
  }

  rememberProviderAccount(req: { type: string; baseURL?: string; apiKey: string; name?: string; email?: string; keyName?: string }) {
    return rememberAccount(this.accountsFile(), vendorKey(req.type, req.baseURL), {
      apiKey: req.apiKey,
      ...(req.name ? { name: req.name } : {}),
      ...(req.email ? { email: req.email } : {}),
      ...(req.keyName ? { keyName: req.keyName } : {}),
    });
  }

  forgetProviderAccount(req: { type: string; baseURL?: string; apiKey: string }) {
    return forgetAccount(this.accountsFile(), vendorKey(req.type, req.baseURL), req.apiKey);
  }

  listModels(req: { type?: string; baseURL?: string; apiKey?: string; command?: string }): Promise<KeyProbeDTO> {
    return probeKey(req);
  }

  testModel(req: { type?: string; baseURL?: string; apiKey?: string; model?: string; effort?: string; command?: string }): Promise<ModelTestDTO> {
    return pingModel(req);
  }

  // ───────────── 图片（输入框粘贴 / 拖入） ─────────────

  /** 粘贴的图片存成数据目录下 pasted-images 里的文件，之后只传路径（对话记录里不会塞图片数据） */
  saveImage(bytes: Uint8Array, mime: string): { ok: true; path: string } | { ok: false; error: string } {
    const ext = ({ "image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp", "image/bmp": ".bmp" } as Record<string, string>)[mime.toLowerCase()];
    if (!ext) return { ok: false, error: `不支持这种图片格式（${mime || "未知"}），请用 PNG / JPG / GIF / WebP` };
    if (!bytes?.byteLength) return { ok: false, error: "剪贴板里的图片是空的" };
    if (bytes.byteLength > MAX_IMAGE_BYTES) return { ok: false, error: `图片太大（超过 ${MAX_IMAGE_BYTES / 1048576} MB），请压缩或截小一点再贴` };
    try {
      const dir = path.join(this.home, "pasted-images");
      fs.mkdirSync(dir, { recursive: true });
      // 文件名由内容决定：同一张图片再贴一次还是同一个文件，输入框那边就能认出重复
      const hash = createHash("sha1").update(bytes).digest("hex").slice(0, 16);
      const file = path.join(dir, `img-${hash}${ext}`);
      if (!fs.existsSync(file)) fs.writeFileSync(file, Buffer.from(bytes));
      return { ok: true, path: file };
    } catch (e: any) {
      return { ok: false, error: `保存图片失败：${e?.message ?? e}` };
    }
  }

  imageDataUrl(p: string): string | null {
    const img = loadImage(p);
    return img ? `data:${img.mime};base64,${img.data}` : null;
  }

  // ───────────── 运行 ─────────────

  async run(req: RunRequest): Promise<RunOutcome> {
    const ac = new AbortController();
    this.runs.set(req.runKey, ac);
    // 停止比这轮开跑先到（界面点了停止、登记还没到）：信号直接置为已中止，这轮起来就停
    const tomb = this.abortTomb.get(req.runKey);
    if (tomb) {
      this.abortTomb.delete(req.runKey);
      if (Date.now() - tomb < 120_000) ac.abort();
    }
    // 这一轮是群里问的：过程 / 结果发回群里；写 / 执行要不要继续在群里问群主（不是等界面上点）；不向群主「提问」，因为人可能不在电脑前
    const g = req.groupReq ? this.groupPending.get(req.groupReq) : undefined;
    if (req.groupReq) this.groupPending.delete(req.groupReq);
    if (g) this.groupActive.set(req.runKey, g.msg);
    // 卡片上要展示的：任务名当标题、被问的问题（原始消息，不带任务提示）、模型名；工具清单随运行过程更新
    const cardModel = req.model || (g ? this.rt.registry.modelOf(req.provider) : undefined);
    const stream: StreamHandle | undefined = g && g.mode === "stream" && g.msg.stream ? await g.msg.stream({ ...(g.title ? { title: g.title } : {}), question: g.msg.text, ...(cardModel ? { model: cardModel } : {}) }).catch(() => undefined) : undefined;
    const prog = stream ? new ProgressText() : undefined;
    const runStartedAt = Date.now();
    const finishGroup = async (r: { reason: string; text?: string; error?: string }) => {
      if (!g) return;
      const body = replyBody(r);
      try {
        if (stream) await stream.finish(body, r.reason !== "final");
        else await g.msg.reply(body);
        // 这次运行里生成的截图 / 图片：文字里只写路径群里看不到，补发成图片消息
        if (r.reason === "final" && g.msg.sendImage) for (const f of findReplyImages(r.text ?? "", runStartedAt)) await g.msg.sendImage(f).catch(() => false);
        if (r.reason === "final") await g.msg.react?.("DONE");
      } catch (e: any) {
        this.log(`[飞书] 群里回复失败：${e?.message ?? e}`);
      }
    };
    const mir = req.mirror && typeof req.mirror.question === "string" ? { title: String(req.mirror.title ?? ""), question: req.mirror.question } : undefined;
    if (mir) this.mirror().question(mir.title, mir.question, Array.isArray(req.images) ? req.images.length : 0);
    // 工作区快照与模型请求并行：以前先等 git add -A 再调模型，大仓库会白白拖长首包
    const changeRoot = req.workspace ? path.resolve(req.workspace) : this.rt.workspace;
    // 改动快照覆盖本轮全部工作区（主工作区 + 多仓的其它隔离工作区）：并行拍，各自失败跳过
    const changeRoots = [...new Set([changeRoot, ...(Array.isArray(req.workspaceRoots) ? req.workspaceRoots.filter(p => typeof p === "string" && p.trim()).slice(0, 8).map(p => path.resolve(p)) : [])])];
    const beforeP = Promise.race([snapshotWorkTrees(changeRoots).catch(() => undefined), new Promise<WorkSnap[] | undefined>(res => setTimeout(() => res(undefined), 8000))]);
    try {
      const loginErr = await this.antigravityLoginError(req.provider);
      if (loginErr) throw new Error(loginErr);
      const r = await this.rt.runTask({
        input: req.input,
        ...(mir?.question || g?.msg.text ? { question: mir?.question || g?.msg.text } : {}),
        images: Array.isArray(req.images) ? req.images.filter(p => typeof p === "string").slice(0, MAX_IMAGES) : undefined,
        provider: req.provider,
        history: req.history,
        workspace: req.workspace,
        ...(Array.isArray(req.workspaceRoots) && req.workspaceRoots.length
          ? { workspaceRoots: req.workspaceRoots.filter(p => typeof p === "string" && p.trim()).slice(0, 8) }
          : {}),
        model: req.model,
        effort: req.effort,
        disabledTools: req.disabledTools,
        ...(req.sessionKey ? { sessionKey: req.sessionKey, freshSession: !!req.fresh } : {}),
        ...(req.noPlugins ? { noPlugins: true } : {}),
        ...(!req.noPlugins && Array.isArray(req.pluginTexts) && this.pluginAi.onDemand() ? { pluginTexts: req.pluginTexts.slice(0, 5).map(String) } : {}),
        mode: "local",
        signal: ac.signal,
        approve: g ? q => this.groupGate.ask(g.msg.conversationId, g.msg.userId, approvalPrompt(q), t => g.msg.reply(t), g.msg.approvalCard) : ({ tool, args, reason }) => this.askApproval(req.runKey, tool, args, reason),
        ...(g ? {} : { ask: (questions: any, signal: any) => this.askUser(req.runKey, questions, signal) }),
        // 任务里用户说了「做完直接提测」这类话时，Agent 用它登记「本轮结束后自动推进」；授权由界面按用户原话核对
        // schedule 只给界面里的对话（飞书群里没有「发回同一个对话」的去处）；wait 谁都能用
        hostTools: { wait: waitTool(ac.signal), ...(g ? {} : { advance_next: advanceNextTool(r => this.host.send("run:advance", { runKey: req.runKey, ...r })), ...(req.sessionKey ? { schedule: scheduleTool(this.schedules, req.sessionKey) } : {}) }) },
        emit: (e: HarnessEvent) => {
          // trace 已落盘完整事件；IPC 只给界面看精简版（model_call.messages 可达数万字）
          this.host.send("run:event", { runKey: req.runKey, event: slimEventForUi(e) });
          const t = prog?.feed(e);
          if (prog) stream?.setMeta?.(prog.meta());
          if (t) stream?.update(t);
        },
      });
      if (mir) this.mirror().answer(mir.title, { reason: r.reason, text: r.text, error: r.error });
      await finishGroup(r);
      const before = await beforeP;
      // 本轮写出来的临时产物（抓文档 / diff 转存 / 解析脚本…）自动清掉，不再堆在 IDEA 的 Unversioned Files 里；
      // 只删本轮（mtime >= 开跑时间）新出现的、明显像临时文件的未跟踪文件，不碰源码和用户旧文件
      const cleaned: string[] = [];
      for (const r of changeRoots) cleaned.push(...(await sweepScratch(r, runStartedAt).catch(() => [])));
      if (cleaned.length) this.log(`[清理] 本轮临时文件 ${cleaned.length} 个：${cleaned.join("、")}`);
      // 改动摘要只是卡片上的附加信息（全仓 git add -A + 逐文件 diff）：不能让大仓库把它拖成「答完了还在转圈」
      const changes = before?.length
        ? await Promise.race([
            this.collectChanges(before, r.runId).catch(() => undefined),
            new Promise<undefined>(res => setTimeout(() => res(undefined), 6000)),
          ])
        : undefined;
      return {
        reason: r.reason,
        text: r.text,
        error: r.error,
        ...(r.retries ? { retries: r.retries } : {}),
        steps: r.steps,
        tokens: r.tokens,
        messages: r.messages,
        traceFile: r.traceFile,
        runId: r.runId,
        ...(changes?.length ? { changes } : {}),
        ...(cleaned.length ? { cleaned } : {}),
      };
    } catch (e: any) {
      // 例如 provider 缺 Key：作为一次失败的运行返回，而不是让 IPC 抛异常
      if (mir) this.mirror().answer(mir.title, { reason: "error", error: e?.message ?? String(e) });
      await finishGroup({ reason: "error", error: e?.message ?? String(e) });
      return { reason: "error", text: "", error: e?.message ?? String(e), steps: 0, tokens: 0, messages: req.history, traceFile: "", runId: "" };
    } finally {
      this.runs.delete(req.runKey);
      this.abortTomb.delete(req.runKey);
      this.groupActive.delete(req.runKey);
      this.denyPending(req.runKey);
    }
  }

  /** 这一轮运行改了哪些文件：和运行前的快照比（多仓逐仓比、合并），diff 正文落盘（鼠标放上去才取），返回摘要。多仓时展示路径带仓库名前缀，绝对路径一并存下供跳转 */
  private async collectChanges(befores: WorkSnap[], runId: string) {
    try {
      const multi = befores.length > 1;
      const perRoot = await Promise.all(
        befores.map(async before => {
          const after = await snapshotWorkTree(before.root).catch(() => undefined);
          if (!after) return { before, files: [] as FileChange[], patches: {} as Record<string, string> };
          const d = await diffSnapshots(before, after).catch(() => ({ files: [] as FileChange[], patches: {} as Record<string, string> }));
          return { before, files: d.files, patches: d.patches };
        }),
      );
      const files: FileChange[] = [];
      const patches: Record<string, string> = {};
      const absPaths: Record<string, string> = {};
      for (const { before, files: fs_, patches: ps } of perRoot) {
        const prefix = multi ? `${path.basename(before.root)}/` : "";
        for (const f of fs_) {
          files.push({ ...f, path: prefix + f.path });
          absPaths[prefix + f.path] = path.resolve(before.root, f.path);
        }
        for (const [k, v] of Object.entries(ps)) {
          if (Object.keys(patches).length >= 120) break;
          patches[prefix + k] = v;
        }
      }
      if (!files.length) return undefined;
      saveRunChanges(path.join(this.home, "run-changes"), runId, patches, befores[0]!.root, absPaths);
      return files;
    } catch {
      return undefined;
    }
  }

  /** 取某次运行里某个文件的 diff 正文 */
  runChangePatch(runId: string, file: string): string {
    return readRunPatch(path.join(this.home, "run-changes"), String(runId), String(file));
  }

  /** 这次运行改动所在的仓库根（拼绝对路径用） */
  runChangeRoot(runId: string): string {
    return readRunRoot(path.join(this.home, "run-changes"), String(runId));
  }

  /** 多仓记录里某个改动文件（展示路径）的绝对路径；旧记录返回空 */
  runChangeAbs(runId: string, file: string): string {
    return readRunFileAbs(path.join(this.home, "run-changes"), String(runId), String(file));
  }

  /** 设置里的「代码跳转 IDE」 */
  jumpIde(): string {
    return (this.config as { jumpIde?: string }).jumpIde ?? "idea";
  }

  // ───────────── 缺陷提醒 ─────────────

  /** 项目管理只接一个：同时配了就用飞书（和工作台一致） */
  private defectSource(): { kind: "feishu"; cfg: NonNullable<Backend["config"]["integrations"]["feishuProject"]> } | { kind: "dingtalk"; cfg: { bin: string } & NonNullable<Backend["config"]["integrations"]["dingtalkProject"]> } | undefined {
    const fp = this.config.integrations.feishuProject;
    if (fp) return { kind: "feishu", cfg: fp };
    const dp = this.config.integrations.dingtalkProject;
    if (dp) return { kind: "dingtalk", cfg: { ...dp, bin: this.config.integrations.dingtalk?.bin ?? "dws" } };
    return undefined;
  }

  private _defects?: DefectWatcher;
  get defects(): DefectWatcher {
    return (this._defects ??= new DefectWatcher(
      path.join(this.home, "defects.json"),
      async () => {
        const s = this.defectSource();
        if (!s) return { enabled: false, ok: true, items: [], at: Date.now() };
        return s.kind === "feishu" ? fetchFeishuDefects(s.cfg) : fetchDingtalkDefects(s.cfg);
      },
      r => this.host.send("defects:changed", r),
      items => {
        const src = this.defectSource()?.kind ?? "feishu";
        const first = items[0];
        this.host.notify?.(items.length === 1 ? `${ENTRY_NAME[src]}：有新的问题指派给你` : `${ENTRY_NAME[src]}：有 ${items.length} 个新的问题指派给你`, items.length === 1 ? first.title : `${first.title} 等`);
      },
    ));
  }

  /** 应用启动后开始定时拉取（默认 3 分钟一次） */
  startDefects(): void {
    this.defects.start(Number(process.env.HARNESS_DEFECT_POLL_MS) || 3 * 60_000, Number(process.env.HARNESS_DEFECT_FIRST_MS) || 2000);
  }

  async defectsGet(): Promise<DefectsResult> {
    return this.defects.get() ?? this.defects.refresh();
  }

  /** 本需求在飞书项目里关联的 bug 清单（宿主预查、注入任务说明用）：5 分钟缓存，只支持飞书来源；查不到只回错误说明，不阻断发送 */
  private bugCache = new Map<string, { at: number; items: Defect[] }>();
  async taskBugs(req: { projectKey?: string; title?: string }): Promise<{ ok: boolean; items: Defect[]; error?: string }> {
    const s = this.defectSource();
    if (!s || s.kind !== "feishu") return { ok: false, items: [], error: "还没有接入飞书项目" };
    const pk = String(req?.projectKey ?? "").trim();
    const title = String(req?.title ?? "").trim();
    if (!pk || !title) return { ok: false, items: [], error: "参数不全" };
    const key = `${pk}|${title}`;
    const hit = this.bugCache.get(key);
    if (hit && Date.now() - hit.at < 5 * 60_000) return { ok: true, items: hit.items };
    const r = await feishuRelatedBugs(s.cfg, pk, title).catch((e): { items: Defect[]; error?: string } => ({ items: [], error: e instanceof Error ? e.message : String(e) }));
    if (!r.error) this.bugCache.set(key, { at: Date.now(), items: r.items });
    return { ok: !r.error, items: r.items, ...(r.error ? { error: r.error } : {}) };
  }

  /**
   * 提测完成在需求群 @ 测试负责人（宿主自动发，不靠模型自觉）：从工作项角色找测试负责人（自带邮箱），
   * 用机器人往任务绑定的群发一张「@测试 已提测，请验收 + MR 列表」卡片。防重在调用方（按回合记）。
   * 取不到人 / 没绑群 / 发送失败只回错误说明，不抛。
   */
  async notifyTesters(req: { projectKey?: string; itemId?: string; chatId?: string; mrs?: Array<{ label: string; url: string }> }): Promise<{ ok: boolean; names?: string[]; error?: string }> {
    const s = this.defectSource();
    if (!s || s.kind !== "feishu") return { ok: false, error: "还没有接入飞书项目" };
    const pk = String(req?.projectKey ?? "").trim();
    const wid = String(req?.itemId ?? "").trim();
    const chatId = String(req?.chatId ?? "").trim();
    const mrs = (Array.isArray(req?.mrs) ? req.mrs : []).filter(m => m && typeof m.url === "string" && /^https?:\/\//.test(m.url)).slice(0, 10);
    if (!/^[\w.-]+$/.test(pk) || !/^\d+$/.test(wid)) return { ok: false, error: "需求工作项信息不全" };
    if (!/^oc_[\w-]+$/.test(chatId)) return { ok: false, error: "还没有绑定需求群" };
    if (!mrs.length) return { ok: false, error: "没有可发的 MR 链接" };
    const { members, error } = await fetchTesterMembers(s.cfg, pk, wid).catch((e): { members: { name: string; email: string }[]; error?: string } => ({ members: [], error: e instanceof Error ? e.message : String(e) }));
    if (!members.length) return { ok: false, error: error ?? "没找到测试负责人" };
    const atLine = members.map(m => `<at email=${m.email}></at>`).join(" ");
    const mrLines = mrs.map(m => `- ${m.label || "MR"} ${m.url}`).join("\n");
    const card = { elements: [{ tag: "div", text: { tag: "lark_md", content: `${atLine} 已提测，请验收：\n${mrLines}` } }] };
    const dir = path.join(os.tmpdir(), "mh-work");
    let file = "";
    try {
      fs.mkdirSync(dir, { recursive: true });
      file = path.join(dir, `tester-card-${Date.now()}.json`);
      fs.writeFileSync(file, JSON.stringify(card), "utf8");
      const out = await new Promise<string>((resolve, reject) => {
        const child = spawnCli("lark-cli", ["--profile", MH_PROFILE, "im", "+messages-send", "--chat-id", chatId, "--as", "bot", "--msg-type", "interactive", "--content", `@${file}`]);
        const chunks: Buffer[] = [];
        child.stdout.on("data", (b: Buffer) => chunks.push(b));
        const errs: Buffer[] = [];
        child.stderr.on("data", (b: Buffer) => errs.length < 20 && errs.push(b));
        child.on("error", reject);
        child.on("close", code => (code === 0 ? resolve(Buffer.concat(chunks).toString("utf8")) : reject(new Error(Buffer.concat(errs).toString("utf8").trim().slice(0, 200) || `lark-cli 退出码 ${code}`))));
      });
      const mid = /"message_id"\s*:\s*"(om_[^"]+)"/.exec(out)?.[1];
      if (!mid) return { ok: false, error: `发送回执异常：${out.replace(/\s+/g, " ").slice(0, 160)}` };
      return { ok: true, names: members.map(m => m.name) };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    } finally {
      if (file) {
        try {
          fs.unlinkSync(file);
        } catch {
          /* 临时文件删不掉不影响主流程 */
        }
      }
    }
  }

  async defectTransitions(key: string): Promise<DefectTransitions> {
    const d = this.defects.find(key);
    const s = this.defectSource();
    if (!d || !s || d.source !== s.kind) return { ok: false, items: [], error: "这个问题已经不在列表里了，请刷新" };
    return s.kind === "feishu" ? feishuTransitions(s.cfg, d) : dingtalkTransitions();
  }

  async defectTransition(key: string, transitionId: string): Promise<DefectActResult> {
    const d = this.defects.find(key);
    const s = this.defectSource();
    if (!d || !s || d.source !== s.kind) return { ok: false, error: "这个问题已经不在列表里了，请刷新" };
    const r = s.kind === "feishu" ? await feishuTransition(s.cfg, d, transitionId) : await dingtalkTransition(s.cfg, d, transitionId);
    if (r.ok) void this.defects.refresh();
    return r;
  }

  // ───────────── 自动化任务 ─────────────

  private _auto?: AutomationEngine;
  get automation(): AutomationEngine {
    return (this._auto ??= new AutomationEngine(path.join(this.home, "automations.json"), (a, signal) => this.runAutomation(a, signal), () => this.host.send("automation:changed", null)));
  }

  /** 应用启动后开始按计划触发 */
  startAutomation(): void {
    this.automation.start(Number(process.env.HARNESS_AUTOMATION_TICK_MS) || 15_000);
  }

  /** 无人值守地跑一次：只读模式不给写入 / 执行类工具，需要确认的操作一律拒绝 */
  private async runAutomation(a: Automation, signal: AbortSignal): Promise<RunResult> {
    const key = `auto:${a.id}:${Date.now()}`;
    try {
      await this.rt.prepare().catch(() => {});
      const off = a.access === "ask" ? undefined : this.rt.tools.filter(t => t.risk === "write" || t.risk === "exec").map(t => t.name);
      const loginErr = await this.antigravityLoginError(a.provider || this.config.defaultProvider);
      if (loginErr) throw new Error(loginErr);
      const r = await this.rt.runTask({
        input: a.prompt,
        question: a.prompt,
        provider: a.provider || this.config.defaultProvider,
        history: [],
        workspace: a.workspace,
        model: a.model,
        disabledTools: off?.length ? off : undefined,
        mode: "local",
        signal,
        approve: a.access === "ask" ? ({ tool, args, reason }) => this.askApproval(key, tool, args, reason) : async () => false,
        emit: () => {},
      });
      this.mirror().answer(`自动化「${a.name}」`, { reason: r.reason, text: r.text, error: r.error });
      if (r.reason === "final") return { status: "done", text: r.text || "（模型没有返回内容）", traceFile: r.traceFile };
      return { status: r.reason === "aborted" ? "aborted" : "error", text: r.text, error: r.error ?? r.reason, traceFile: r.traceFile };
    } catch (e: any) {
      return { status: "error", text: "", error: e?.message ?? String(e) };
    } finally {
      this.denyPending(key);
    }
  }

  abort(runKey: string): void {
    this.runs.get(runKey)?.abort();
    this.denyPending(runKey);
    const now = Date.now();
    this.abortTomb.set(runKey, now);
    for (const [k, t] of this.abortTomb) if (now - t > 120_000) this.abortTomb.delete(k);
  }

  private askApproval(runKey: string, tool: Tool, args: unknown, reason: string): Promise<boolean> {
    if (this.alwaysAllow.has(tool.name)) return Promise.resolve(true);
    const id = `ap-${++this.approvalSeq}`;
    return new Promise<boolean>(resolve => {
      this.pending.set(id, { runKey, tool: tool.name, resolve });
      const req: ApprovalRequest = { id, runKey, tool: tool.name, risk: tool.risk, reason, args };
      this.host.send("approval:request", req);
    });
  }

  respondApproval(id: string, approved: boolean, remember: boolean): void {
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id);
    p.resolve(approved);
    // 记住的是工具名，只在本次应用运行期间有效；危险命令规则仍然优先拦截
    if (approved && remember) this.alwaysAllow.add(p.tool);
  }

  /** AI 向操作人提问：发给界面等回答；操作人跳过、运行被停止都返回 null */
  private askUser(runKey: string, questions: AskQuestion[], signal: AbortSignal): Promise<AskAnswer[] | null> {
    if (signal.aborted) return Promise.resolve(null);
    const id = `ask-${++this.askSeq}`;
    return new Promise(resolve => {
      const done = (a: AskAnswer[] | null) => {
        signal.removeEventListener("abort", onAbort);
        this.asks.delete(id);
        resolve(a);
      };
      const onAbort = () => done(null);
      signal.addEventListener("abort", onAbort, { once: true });
      this.asks.set(id, { runKey, questions, resolve: done });
      this.host.send("ask:request", { id, runKey, questions });
    });
  }

  /** 还没回答的提问清单：界面重挂载（切页回来 / 重启）时补拉，卡片不能因为界面重订阅而消失——
   *  卡片没了、后端还在等，就成了「任务像在跑、其实永远等不到回答」的假死 */
  listAsks(): Array<{ id: string; runKey: string; questions: AskQuestion[] }> {
    return [...this.asks.entries()].map(([id, p]) => ({ id, runKey: p.runKey, questions: p.questions }));
  }

  /** 界面交回操作人的回答（null = 跳过）；只认问过的问题和选项里的内容，长度做限制 */
  respondAsk(id: string, answers: Array<{ id?: unknown; picked?: unknown; text?: unknown }> | null): void {
    const p = this.asks.get(id);
    if (!p) return;
    if (!Array.isArray(answers)) return p.resolve(null);
    p.resolve(
      p.questions.map(q => {
        const a = answers.find(x => x?.id === q.id);
        const picked = Array.isArray(a?.picked) ? a.picked.filter((x): x is string => typeof x === "string" && !!q.options?.includes(x)) : [];
        const text = typeof a?.text === "string" && q.allowText !== false ? a.text.trim().slice(0, 2000) : "";
        return { id: q.id, question: q.question, picked: q.multiple ? picked : picked.slice(0, 1), ...(text ? { text } : {}) };
      }),
    );
  }

  private denyPending(runKey: string) {
    for (const p of [...this.asks.values()]) if (p.runKey === runKey) p.resolve(null);
    for (const [id, p] of this.pending) {
      if (p.runKey === runKey) {
        this.pending.delete(id);
        p.resolve(false);
        this.host.send("approval:gone", id);
      }
    }
  }

  // ───────────── Trace ─────────────

  listTraces(): TraceInfo[] {
    const dir = this.resolve(this.config.traceDir);
    if (!fs.existsSync(dir)) return [];
    // 很久以前的旧 trace 顺手清掉（超 30 天且不在最近 200 个里），不然会越攒越多几百 MB
    pruneTraces(dir);
    const files = fs
      .readdirSync(dir)
      .filter(f => f.endsWith(".jsonl"))
      .map(f => {
        const file = path.join(dir, f);
        try {
          const st = fs.statSync(file);
          return { f, file, mtime: st.mtimeMs, size: st.size };
        } catch {
          return undefined;
        }
      })
      .filter((x): x is { f: string; file: string; mtime: number; size: number } => !!x)
      .sort((a, b) => b.mtime - a.mtime)
      .slice(0, 300);
    return files.map(({ f, file, mtime, size }) => {
      let input = "";
      let provider = "";
      let reason = "";
      // 只读首尾两行，不把每个几 MB 的 trace 整份读进来（否则打开「历史运行」会卡住主进程）
      const { first, last } = readTraceEnds(file);
      const e = first?.event;
      if (e?.type === "run_start") {
        input = e.input;
        provider = e.provider;
      }
      const l = last?.event;
      if (l?.type === "done") reason = l.reason;
      return { file, name: f.replace(/\.jsonl$/, ""), mtime, size, input, provider, reason };
    });
  }

  readTrace(file: string): TraceLineDTO[] {
    const dir = this.resolve(this.config.traceDir);
    const abs = path.resolve(file);
    // 只允许读 trace 目录内的 jsonl，防止渲染进程被利用来读任意文件
    if (path.dirname(abs).toLowerCase() !== dir.toLowerCase() || !abs.endsWith(".jsonl")) {
      throw new Error("非法的 trace 路径");
    }
    return readTrace(abs).map(l => ({ ts: l.ts, event: l.event }));
  }

  // ───────────── 飞书通道 ─────────────

  private log(line: string) {
    const s = `${new Date().toLocaleTimeString()} ${line}`;
    this.channelLogs.push(s);
    if (this.channelLogs.length > 500) this.channelLogs.splice(0, 100);
    this.host.send("channel:log", s);
  }

  channelStart(): { ok: boolean; error?: string } {
    if (this.lark) return { ok: true };
    const cfg = this.config.channels.larkCli;
    if (!cfg) return { ok: false, error: "配置里没有 channels.larkCli，请先在「设置」里添加" };
    const sessions = new SessionManager(
      this.rt,
      l => this.log(l),
      {
        binding: chatId => this.taskGroups.get(chatId),
        repoPath: name => this.config.repos[name]?.path,
        defaultReply: () => this.config.channels.larkCli?.groupReply ?? "stream",
        siblings: chatId => this.groupSiblings.get(chatId) ?? [],
        dispatch: (b, msg) => this.groupDispatch(b, msg),
        stop: chatId => this.groupStop(chatId),
        tasks: () => this.openTasks,
        // 群成员在群里问的、主进程里答的：同步给界面，记进任务的事件流（界面没开就算了，只是少一条记录）
        record: (b, e) => {
          if (this.host.ready?.()) this.host.send("group:log", { taskId: b.taskId, ...e });
        },
      },
      this.groupGate,
      undefined,
      undefined,
      // 群记忆落数据目录，重启后还在（群里交代的找谁/负责人等信息记下来，答疑时带上）
      new GroupMemory(path.join(this.home, "group-memory.jsonl"), { onError: e => this.log(`[group-memory] 写入群记忆失败：${e instanceof Error ? e.message : String(e)}`) }),
    );
    // 群里发来的图片 / 文件下载到数据目录下（超过 30 天的顺手清掉）
    const attachDir = path.join(this.home, "feishu-attachments");
    sweepAttachments(attachDir);
    const ch = new LarkCliChannel(cfg, l => this.log(l), undefined, { attachDir, stateFile: path.join(this.home, "feishu-seen.json"), mentionFile: path.join(this.home, "group-mentions.json") });
    ch.start(
      m => void sessions.handle(m),
      a => {
        if (!sessions.handleAction(a)) this.log("[feishu-cli] 收到卡片点击，但对应的确认已经过期或不是你本人点的");
      },
    );
    this.lark = ch;
    this.host.keepAwake?.(true);
    this.log("飞书通道启动中…");
    return { ok: true };
  }

  /**
   * 群主在需求群里说话：交给界面里这个任务自己的对话去跑（带任务全部上下文、产物、工具），跑的时候由 run() 把过程 / 结果发回群里。
   * 界面还没加载好、或界面说接不了（任务被删了等）就返回 false，由会话在主进程里答
   */
  private async groupDispatch(b: TaskGroupBinding, msg: IncomingMessage): Promise<boolean> {
    if (!this.host.ready?.()) return false;
    // 派出去很久都没开跑的（任务被删了、界面重载过）清掉，免得越攒越多
    for (const [k, v] of this.groupPending) if (Date.now() - v.at > 6 * 3600_000) this.groupPending.delete(k);
    const reqId = `g${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const ok = await new Promise<boolean>(resolve => {
      const timer = setTimeout(() => resolve(false), 8000);
      this.groupPending.set(reqId, {
        msg,
        mode: replyModeOf(b, this.config.channels.larkCli?.groupReply),
        title: b.title,
        at: Date.now(),
        ack: v => (clearTimeout(timer), resolve(v)),
      });
      this.host.send("group:inbound", { reqId, taskId: b.taskId, text: msg.text, ...(msg.guest ? { guest: true, from: msg.userName ?? "" } : {}), ...(msg.fromBot ? { fromBot: true, from: msg.userName ?? "" } : {}), ...(msg.context ? { context: msg.context } : {}), ...(msg.images?.length ? { images: msg.images } : {}) });
    });
    if (!ok) this.groupPending.delete(reqId);
    return ok;
  }

  /** 界面回复：这条群消息接了没有、前面有任务在跑要不要排队 */
  groupAck(reqId: string, ok: boolean, queued: boolean): boolean {
    const p = this.groupPending.get(reqId);
    // 已经超时被主进程自己接手了（或不存在）：返回 false，界面就不要再跑这一条，免得同一条消息跑两遍
    if (!p) return false;
    p.ack(ok);
    if (ok && queued) void p.msg.reply("收到，前面这个任务还在进行，做完就处理你这条。").catch(() => {});
    return ok;
  }

  /** 界面接了又没法处理（排队期间任务被删了等）：告诉群里 */
  groupDrop(reqId: string, why: string): void {
    const p = this.groupPending.get(reqId);
    if (!p) return;
    this.groupPending.delete(reqId);
    void p.msg.reply(why).catch(() => {});
  }

  /** 群主在群里发 /stop：中断这个群正在跑的任务 */
  private groupStop(chatId: string): boolean {
    let n = 0;
    for (const [runKey, m] of this.groupActive) {
      if (m.chatId === chatId) {
        this.runs.get(runKey)?.abort();
        n++;
      }
    }
    return n > 0;
  }

  /** 软件里的对话和结果同步到飞书智能体（配置每次现读，设置里改了立刻生效） */
  /** 需求群 → 绑定的任务（桌面端同步过来；飞书群里的提问据此按需求回答） */
  private taskGroups = new Map<string, TaskGroupBinding>();
  private openTasks: TaskGroupBinding[] = [];
  /** 群 → 绑定在它上面的所有任务标题（一个群绑了好几个任务时，只有第一个生效，群里会提示） */
  private groupSiblings = new Map<string, string[]>();
  syncTaskGroups(list: TaskGroupBindingDTO[]): void {
    const m = new Map<string, TaskGroupBinding>();
    const sib = new Map<string, string[]>();
    // 所有没完成的任务（含没关联群的）：飞书里发 /任务 列出来给你选
    this.openTasks = list
      .filter(b => b && typeof b.taskId === "string" && b.taskId && typeof b.title === "string")
      .sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0))
      .map(b => ({ groupId: typeof b.groupId === "string" ? b.groupId : "", taskId: b.taskId, title: b.title, briefing: String(b.briefing ?? ""), repos: Array.isArray(b.repos) ? b.repos : [], reply: b.reply, provider: b.provider, model: b.model }));
    for (const b of list) {
      if (!b || typeof b.groupId !== "string" || !b.groupId) continue;
      if (!m.has(b.groupId)) m.set(b.groupId, { ...b, repos: Array.isArray(b.repos) ? b.repos : [] });
      sib.set(b.groupId, [...(sib.get(b.groupId) ?? []), String(b.title ?? "")]);
    }
    this.taskGroups = m;
    this.groupSiblings = sib;
  }

  private _mirror?: FeishuMirror;
  private mirror(): FeishuMirror {
    return (this._mirror ??= new FeishuMirror(
      () => this.config.channels.larkCli,
      cfg => withRetry((a, s) => runOnce(cfg, a, s), l => this.log(l)),
      l => this.log(l),
    ));
  }

  /**
   * 飞书「登录」（设置 → 办公集成）：没有专属机器人就创建，有就直接连接。
   * M-Harness 只用自己专属的飞书机器人（lark-cli 里名为 m-harness 的独立配置），不借用本机别的软件（如 Flowship）的：
   * 1. 本机还没有这个专属配置 → 走 lark-cli 官方流程新建机器人（浏览器里确认一次）；已经有就直接用
   * 2. 用这个配置授权登录（拿到你的飞书账号，机器人才知道把消息发给谁）
   * 3. 把配置绑定到 M-Harness（binArgs 指向专属配置）、把你加进「允许的用户」，启动通道，并发一条欢迎语
   */
  async feishuSetup(hooks: LoginHooks): Promise<FeishuSetupResult> {
    const bin = this.config.channels.larkCli?.bin ?? "lark-cli";
    const base = { bin };
    const spec = { bin, binArgs: ["--profile", MH_PROFILE] };
    const v = await larkStatus(base);
    if (!v.installed) return { ok: false, message: v.detail ?? "没有找到 lark-cli，请重装软件或在设置里指定路径" };
    if (this.loggingIn.has("lark")) return { ok: false, message: "已经有一个飞书登录流程在进行" };
    this.loggingIn.add("lark");
    try {
      const had = await larkProfileExists(base, MH_PROFILE);
      if (!had) {
        hooks.onStep?.("正在创建 M-Harness 专属的飞书机器人…");
        const c = await larkCreateProfile(base, MH_PROFILE, hooks);
        if (!c.ok) return { ok: false, message: c.message };
      }
      let st = await larkStatus(spec);
      if (!st.openId) {
        hooks.onStep?.("正在授权登录飞书…");
        const r = await loginCli("lark", spec, hooks);
        if (!r.ok) return { ok: false, message: r.message };
        st = await larkStatus(spec);
      }
      if (!st.openId) return { ok: false, message: "没有读到你的飞书账号，请重试一次" };
      if (!st.botReady) return { ok: false, message: "机器人还没就绪（应用配置没有完成），请重试一次" };

      hooks.onStep?.("正在保存设置并启动飞书通道…");
      const bound = this.bindLark(st.openId);
      if (!bound.ok) return { ok: false, message: bound.error };
      this.channelStart();

      hooks.onStep?.("正在飞书里给你发一条欢迎消息…");
      const w = await this.mirror().welcome(
        ["🤖 **你的 M-Harness 智能体已就绪**", "", "- 在这里给我发消息，就能和软件里的模型对话（默认只读）", "- 你在软件里的对话和运行结果，也会同步到这个聊天里，手机上随时能看"].join("\n"),
      );
      if (!w.ok) this.log(`欢迎消息没发出去：${w.error}`);
      return { ok: true, message: had ? "已连接 M-Harness 专属的飞书机器人" : "已创建 M-Harness 专属的飞书机器人并启动", user: st.user, welcomed: w.ok };
    } finally {
      this.loggingIn.delete("lark");
    }
  }

  /** 机器人前置检查（不发消息）：绑定 / 登录 / 机器人身份 / 通道 / 最近收到消息 */
  async feishuBotCheck(): Promise<FeishuBotTestResult> {
    const steps: FeishuBotTestResult["steps"] = [];
    const push = (name: string, ok: boolean, detail?: string) => void steps.push({ name, ok, detail });
    const done = (message: string, lastInboundAt?: number): FeishuBotTestResult => ({ ok: steps.every(s => s.ok), steps, message, lastInboundAt });
    const cfg = this.config.channels.larkCli;
    if (!cfg || !isBound(cfg)) {
      push("机器人已绑定", false, "还没有 M-Harness 专属的飞书机器人：点上面飞书（lark-cli）的「登录」会自动创建并绑定");
      return done("还没有机器人");
    }
    const st = await larkStatus(this.cliSpec("lark"));
    push("飞书连接就绪", st.authenticated && !!st.botReady, st.authenticated ? (st.botReady ? undefined : "机器人应用还没配置完成，重新点一次「登录」") : st.detail ?? "还没登录飞书");
    if (!(st.authenticated && st.botReady)) return done("飞书还没连通");
    const at = this.lark?.lastInboundAt;
    push("消息通道运行中", !!this.lark, this.lark ? undefined : cfg.allowUsers?.length ? "通道没有运行，查看通道运行日志" : "还没有「允许的用户」，通道不会启动");
    return done(steps.every(s => s.ok) ? "前置检查全部通过" : "有一项没通过", at);
  }

  /** 机器人打招呼：往你和机器人的聊天里真发一条消息，用来确认「发消息」是通的 */
  async feishuBotHello(): Promise<{ ok: boolean; message: string }> {
    const cfg = this.config.channels.larkCli;
    if (!cfg || !isBound(cfg)) return { ok: false, message: "还没有机器人，先点飞书（lark-cli）的「登录」" };
    const w = await this.mirror().welcome(["👋 **我是 M-Harness 机器人**", "", "收到这条消息，说明「发消息」是通的。", "再给我回复一句话，就能测试「收消息」。"].join("\n"));
    return w.ok ? { ok: true, message: "已发送，去飞书里看看机器人的聊天；再回复它一句话可以测试接收" } : { ok: false, message: w.error ?? "发送失败" };
  }

  /** 把 M-Harness 绑定到专属机器人：binArgs 指向专属配置，并把登录的本人加进「允许的用户」（保存后按新配置自动启动通道） */
  private bindLark(openId: string): { ok: true } | { ok: false; error: string } {
    let cfg: any;
    try {
      cfg = JSON.parse(this.configText().replace(/^\uFEFF/, ""));
    } catch {
      return { ok: false, error: "配置文件读不了，请先修好配置文件" };
    }
    cfg.channels ??= {};
    const lark = (cfg.channels.larkCli ??= { bin: "lark-cli" });
    // open_id 是跟着机器人（应用）走的：换了机器人，旧名单里的 id 在新机器人这里没用，要重来
    const keep = isBound(lark) && Array.isArray(lark.allowUsers) ? lark.allowUsers : [];
    lark.binArgs = ["--profile", MH_PROFILE];
    lark.allowUsers = Array.from(new Set([...keep, openId]));
    const saved = this.saveConfig(JSON.stringify(cfg, null, 2));
    return saved.ok ? { ok: true } : { ok: false, error: saved.error ?? "保存设置失败" };
  }

  /** 打开软件时自动启动飞书通道（默认开启，没有手动启停的按钮） */
  autoStartChannel(): void {
    if (process.env.HARNESS_NO_SETUP) return;
    void this.ensureChannel();
  }

  /**
   * 打开软件时飞书全自动对接（办公平台是飞书时）：
   * 已绑定 → 直接启动通道；专属机器人已登录但没绑定 → 补绑定；本机还没有专属机器人 → 自动创建（浏览器里确认一次）并绑定、启动、发欢迎语。
   * 每次启动只尝试一次；失败只记日志，不弹窗打扰，也不影响其它功能。
   */
  async autoConnectFeishu(hooks: LoginHooks): Promise<void> {
    if (process.env.HARNESS_NO_SETUP) return;
    const active = this.config.office?.active;
    if (active && active !== "feishu") return;
    if (this.config.channels.larkCli?.autoStart === false) return;
    await this.ensureChannel();
    if (isBound(this.config.channels.larkCli)) return;
    this.log("本机还没有 M-Harness 专属的飞书机器人，正在自动创建（需要在浏览器里确认一次）…");
    const r = await this.feishuSetup(hooks);
    this.log(r.ok ? `飞书自动对接完成：${r.message}` : `飞书自动对接没有完成：${r.message}（可到「设置 → 办公集成」点飞书的「登录」重试）`);
  }

  private ensuring = false;
  /**
   * 通道默认开启：绑定了 M-Harness 专属机器人就自动启动。
   * - 没绑定：不借用本机别的软件的机器人。专属机器人已经登录好（比如上次创建到一半退出）就补绑定，否则等用户在「设置 → 办公集成」点飞书的「登录」创建
   * - 绑定了但没设「允许的用户」：用这个机器人登录的本人补上（只有你自己能驱动它）再启动
   */
  private async ensureChannel(): Promise<void> {
    const cfg = this.config.channels.larkCli;
    if (this.lark || this.ensuring) return;
    if (cfg?.autoStart === false) return;
    if (cfg && autoStartDecision(cfg).start) {
      this.channelStart();
      return;
    }
    this.ensuring = true;
    try {
      const st = await larkStatus(this.cliSpec("lark"));
      if (!st.openId || !st.botReady) {
        this.log("飞书通道还没启动：还没有 M-Harness 专属的飞书机器人");
        return;
      }
      const b = this.bindLark(st.openId); // 保存后会按新配置自动启动
      if (b.ok) this.log("已绑定 M-Harness 专属飞书机器人，并把你自己加进「允许的用户」，飞书通道自动启动");
    } finally {
      this.ensuring = false;
    }
  }

  /** 打开软件时：用你自己的飞书机器人给你本人发一条「已上线」。没配飞书 / 关了开关 / 发不出去都只记一行日志，不影响使用 */
  async onlineNotice(version: string): Promise<void> {
    const cfg = this.config.channels.larkCli;
    if (!cfg || !isBound(cfg)) return; // 没绑定自己的机器人时不发，免得借本机别的软件的机器人
    try {
      const r = await sendOnlineNotice(cfg, { version, host: os.hostname(), at: new Date() }, (a, s) => runOnce(cfg, a, s));
      this.log(r.sent ? `已在飞书里提醒你「M-Harness 已上线」（${r.to}）` : `没有发「已上线」提醒：${r.reason}`);
    } catch (e: any) {
      this.log(`没有发「已上线」提醒：${e?.message ?? e}`);
    }
  }

  channelStop(): void {
    if (!this.lark) return;
    this.lark.stop();
    this.lark = undefined;
    this.host.keepAwake?.(false);
    this.log("飞书通道已停止");
  }

  dispose(): void {
    for (const ac of this.runs.values()) ac.abort();
    this._auto?.stop();
    this._defects?.stop();
    void this._pluginHost?.stopAll();
    void this._dsh?.stopAll();
    void this._db?.closeAll();
    for (const a of this._auto?.list() ?? []) this._auto?.abort(a.id);
    this.channelStop();
    this.schedules.dispose();
    void this.mcp.dispose();
  }
}
