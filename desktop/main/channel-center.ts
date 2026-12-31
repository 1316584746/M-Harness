import * as os from "node:os";
import * as path from "node:path";
import { LarkCliChannel, MH_PROFILE, autoStartDecision, isBound, runOnce } from "../../src/channels/lark-cli";
import { FeishuMirror } from "../../src/channels/mirror";
import { sendOnlineNotice } from "../../src/channels/online-notice";
import { SessionManager } from "../../src/channels/session";
import { GroupMemory } from "../../src/channels/group-memory";
import { sweepAttachments, withRetry } from "../../src/channels/feishu-api";
import type { ApprovalGate, GroupQA, TaskGroupBinding } from "../../src/channels/group-task";
import type { IncomingMessage } from "../../src/channels/types";
import type { HarnessConfig } from "../../src/config";
import type { Runtime } from "../../src/runtime";
import { larkCreateProfile, larkProfileExists, larkStatus, loginCli, type LoginHooks } from "../../src/tools/cli-status";
import type { GroupRegistry } from "./group-registry";
import type { FeishuBotTestResult, FeishuSetupResult } from "../shared/api";

/**
 * 飞书通道本体——从 backend.ts 渐进拆出的第十块（M6 通道分区第四块，通道收尾）。
 * 管通道的起停与登录对接：专属机器人创建/授权/绑定、自动启动与自动对接、上线提醒、机器人前置检查；
 * 会话分发本身在 SessionManager、群登记在 GroupRegistry、派发记账在 GroupDispatchBook，本类只做生命周期编排。
 * 配置、Runtime、群组数据都用 Dep 回调现取（设置改了立刻生效），外部命令全走 lark-cli 工具层。
 */
export interface ChannelCenterDeps {
  /** 数据 home（群记忆/附件/已读状态都落这里） */
  home: () => string;
  /** 当前完整配置（每次现读） */
  config: () => HarnessConfig;
  /** 配置文件原文（绑定时改它再走 saveConfig 原子写） */
  configText: () => string;
  /** 保存配置文本（成功后 Backend 会重载配置并按新值启停通道） */
  saveConfig: (text: string) => { ok: boolean; error?: string };
  /** 当前 Runtime（建会话管理器用；重载后是新实例，故每次现取） */
  runtime: () => Runtime;
  /** 通道日志（统一走 ChannelLog） */
  log: (line: string) => void;
  /** 界面是否就绪（群成员在主进程里答的记录同步给界面用） */
  ready: () => boolean;
  /** 把群记录事件发给界面（group:log） */
  sendGroupLog: (taskId: string, e: GroupQA) => void;
  /** 通道运行时保持系统不休眠 */
  keepAwake: (on: boolean) => void;
  /** 群绑定登记（查绑定/同群任务/未完成任务） */
  registry: GroupRegistry;
  /** 群审批门（与 Backend 的 run() 共用同一实例） */
  gate: ApprovalGate;
  /** 群消息派发（交给界面任务对话去跑） */
  dispatch: (b: TaskGroupBinding, msg: IncomingMessage) => Promise<boolean>;
  /** 群里 /stop：中断该群正在跑的任务 */
  stopGroup: (chatId: string) => boolean;
  /** lark-cli 的调用规格（bin/binArgs） */
  cliSpec: (kind: string) => { bin: string; binArgs?: string[] };
  /** 登录流程占用集合（与 Backend 的集成登录共用，防并发） */
  loggingIn: () => Set<string>;
}

export class ChannelCenter {
  private lark?: LarkCliChannel;
  private ensuring = false;
  private _mirror?: FeishuMirror;

  constructor(private deps: ChannelCenterDeps) {}

  /** 通道当前是否在跑（界面状态展示用） */
  get running(): boolean {
    return !!this.lark;
  }

  /** 最近一次收到消息的时间（机器人前置检查展示用） */
  get lastInboundAt(): number | undefined {
    return this.lark?.lastInboundAt;
  }

  private get cfg() {
    return this.deps.config().channels.larkCli;
  }

  /** 飞书镜像同步（软件里的对话和结果同步到飞书智能体，配置每次现读）；run() 的群回复与自动化通知共用 */
  mirror(): FeishuMirror {
    return (this._mirror ??= new FeishuMirror(
      () => this.cfg,
      cfg => withRetry((a, s) => runOnce(cfg, a, s), l => this.deps.log(l)),
      l => this.deps.log(l),
    ));
  }

  /** 启动飞书通道：建会话管理器（接群登记/派发/审批门/群记忆）+ lark-cli 通道并开始收消息；已在跑直接返回成功 */
  start(): { ok: boolean; error?: string } {
    if (this.lark) return { ok: true };
    const cfg = this.cfg;
    if (!cfg) return { ok: false, error: "配置里没有 channels.larkCli，请先在「设置」里添加" };
    const sessions = new SessionManager(
      this.deps.runtime(),
      l => this.deps.log(l),
      {
        binding: chatId => this.deps.registry.binding(chatId),
        repoPath: name => this.deps.config().repos[name]?.path,
        defaultReply: () => this.cfg?.groupReply ?? "stream",
        siblings: chatId => this.deps.registry.siblings(chatId),
        dispatch: (b, msg) => this.deps.dispatch(b, msg),
        stop: chatId => this.deps.stopGroup(chatId),
        tasks: () => this.deps.registry.tasks(),
        // 群成员在群里问的、主进程里答的：同步给界面，记进任务的事件流（界面没开就算了，只是少一条记录）
        record: (b, e) => {
          if (this.deps.ready()) this.deps.sendGroupLog(b.taskId, e);
        },
      },
      this.deps.gate,
      undefined,
      undefined,
      // 群记忆落数据目录，重启后还在（群里交代的找谁/负责人等信息记下来，答疑时带上）
      new GroupMemory(path.join(this.deps.home(), "group-memory.jsonl"), { onError: e => this.deps.log(`[group-memory] 写入群记忆失败：${e instanceof Error ? e.message : String(e)}`) }),
    );
    // 群里发来的图片 / 文件下载到数据目录下（超过 30 天的顺手清掉）
    const attachDir = path.join(this.deps.home(), "feishu-attachments");
    sweepAttachments(attachDir);
    const ch = new LarkCliChannel(cfg, l => this.deps.log(l), undefined, { attachDir, stateFile: path.join(this.deps.home(), "feishu-seen.json"), mentionFile: path.join(this.deps.home(), "group-mentions.json") });
    ch.start(
      m => void sessions.handle(m),
      a => {
        if (!sessions.handleAction(a)) this.deps.log("[feishu-cli] 收到卡片点击，但对应的确认已经过期或不是你本人点的");
      },
    );
    this.lark = ch;
    this.deps.keepAwake(true);
    this.deps.log("飞书通道启动中…");
    return { ok: true };
  }

  /** 停止飞书通道（没在跑时无操作） */
  stop(): void {
    if (!this.lark) return;
    this.lark.stop();
    this.lark = undefined;
    this.deps.keepAwake(false);
    this.deps.log("飞书通道已停止");
  }

  /**
   * 飞书「登录」（设置 → 办公集成）：没有专属机器人就创建，有就直接连接。
   * M-Harness 只用自己专属的飞书机器人（lark-cli 里名为 m-harness 的独立配置），不借用本机别的软件（如 Flowship）的：
   * 1. 本机还没有这个专属配置 → 走 lark-cli 官方流程新建机器人（浏览器里确认一次）；已经有就直接用
   * 2. 用这个配置授权登录（拿到你的飞书账号，机器人才知道把消息发给谁）
   * 3. 把配置绑定到 M-Harness（binArgs 指向专属配置）、把你加进「允许的用户」，启动通道，并发一条欢迎语
   */
  async feishuSetup(hooks: LoginHooks): Promise<FeishuSetupResult> {
    const bin = this.cfg?.bin ?? "lark-cli";
    const base = { bin };
    const spec = { bin, binArgs: ["--profile", MH_PROFILE] };
    const v = await larkStatus(base);
    if (!v.installed) return { ok: false, message: v.detail ?? "没有找到 lark-cli，请重装软件或在设置里指定路径" };
    if (this.deps.loggingIn().has("lark")) return { ok: false, message: "已经有一个飞书登录流程在进行" };
    this.deps.loggingIn().add("lark");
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
      this.start();

      hooks.onStep?.("正在飞书里给你发一条欢迎消息…");
      const w = await this.mirror().welcome(
        ["🤖 **你的 M-Harness 智能体已就绪**", "", "- 在这里给我发消息，就能和软件里的模型对话（默认只读）", "- 你在软件里的对话和运行结果，也会同步到这个聊天里，手机上随时能看"].join("\n"),
      );
      if (!w.ok) this.deps.log(`欢迎消息没发出去：${w.error}`);
      return { ok: true, message: had ? "已连接 M-Harness 专属的飞书机器人" : "已创建 M-Harness 专属的飞书机器人并启动", user: st.user, welcomed: w.ok };
    } finally {
      this.deps.loggingIn().delete("lark");
    }
  }

  /** 机器人前置检查（不发消息）：绑定 / 登录 / 机器人身份 / 通道 / 最近收到消息 */
  async feishuBotCheck(): Promise<FeishuBotTestResult> {
    const steps: FeishuBotTestResult["steps"] = [];
    const push = (name: string, ok: boolean, detail?: string) => void steps.push({ name, ok, detail });
    const done = (message: string, lastInboundAt?: number): FeishuBotTestResult => ({ ok: steps.every(s => s.ok), steps, message, lastInboundAt });
    const cfg = this.cfg;
    if (!cfg || !isBound(cfg)) {
      push("机器人已绑定", false, "还没有 M-Harness 专属的飞书机器人：点上面飞书（lark-cli）的「登录」会自动创建并绑定");
      return done("还没有机器人");
    }
    const st = await larkStatus(this.deps.cliSpec("lark"));
    push("飞书连接就绪", st.authenticated && !!st.botReady, st.authenticated ? (st.botReady ? undefined : "机器人应用还没配置完成，重新点一次「登录」") : st.detail ?? "还没登录飞书");
    if (!(st.authenticated && st.botReady)) return done("飞书还没连通");
    const at = this.lastInboundAt;
    push("消息通道运行中", !!this.lark, this.lark ? undefined : cfg.allowUsers?.length ? "通道没有运行，查看通道运行日志" : "还没有「允许的用户」，通道不会启动");
    return done(steps.every(s => s.ok) ? "前置检查全部通过" : "有一项没通过", at);
  }

  /** 机器人打招呼：往你和机器人的聊天里真发一条消息，用来确认「发消息」是通的 */
  async feishuBotHello(): Promise<{ ok: boolean; message: string }> {
    const cfg = this.cfg;
    if (!cfg || !isBound(cfg)) return { ok: false, message: "还没有机器人，先点飞书（lark-cli）的「登录」" };
    const w = await this.mirror().welcome(["👋 **我是 M-Harness 机器人**", "", "收到这条消息，说明「发消息」是通的。", "再给我回复一句话，就能测试「收消息」。"].join("\n"));
    return w.ok ? { ok: true, message: "已发送，去飞书里看看机器人的聊天；再回复它一句话可以测试接收" } : { ok: false, message: w.error ?? "发送失败" };
  }

  /** 把 M-Harness 绑定到专属机器人：binArgs 指向专属配置，并把登录的本人加进「允许的用户」（保存后按新配置自动启动通道） */
  private bindLark(openId: string): { ok: true } | { ok: false; error: string } {
    let cfg: any;
    try {
      cfg = JSON.parse(this.deps.configText().replace(/^\uFEFF/, ""));
    } catch {
      return { ok: false, error: "配置文件读不了，请先修好配置文件" };
    }
    cfg.channels ??= {};
    const lark = (cfg.channels.larkCli ??= { bin: "lark-cli" });
    // open_id 是跟着机器人（应用）走的：换了机器人，旧名单里的 id 在新机器人这里没用，要重来
    const keep = isBound(lark) && Array.isArray(lark.allowUsers) ? lark.allowUsers : [];
    lark.binArgs = ["--profile", MH_PROFILE];
    lark.allowUsers = Array.from(new Set([...keep, openId]));
    const saved = this.deps.saveConfig(JSON.stringify(cfg, null, 2));
    return saved.ok ? { ok: true } : { ok: false, error: saved.error ?? "保存设置失败" };
  }

  /** 打开软件时自动启动飞书通道（默认开启，没有手动启停的按钮） */
  autoStart(): void {
    if (process.env.HARNESS_NO_SETUP) return;
    void this.ensureChannel();
  }

  /**
   * 打开软件时飞书全自动对接（办公平台是飞书时）：
   * 已绑定 → 直接启动通道；专属机器人已登录但没绑定 → 补绑定；本机还没有专属机器人 → 自动创建（浏览器里确认一次）并绑定、启动、发欢迎语。
   * 每次启动只尝试一次；失败只记日志，不弹窗打扰，也不影响其它功能。
   */
  async autoConnect(hooks: LoginHooks): Promise<void> {
    if (process.env.HARNESS_NO_SETUP) return;
    const active = this.deps.config().office?.active;
    if (active && active !== "feishu") return;
    if (this.cfg?.autoStart === false) return;
    await this.ensureChannel();
    if (isBound(this.cfg)) return;
    this.deps.log("本机还没有 M-Harness 专属的飞书机器人，正在自动创建（需要在浏览器里确认一次）…");
    const r = await this.feishuSetup(hooks);
    this.deps.log(r.ok ? `飞书自动对接完成：${r.message}` : `飞书自动对接没有完成：${r.message}（可到「设置 → 办公集成」点飞书的「登录」重试）`);
  }

  /**
   * 通道默认开启：绑定了 M-Harness 专属机器人就自动启动。
   * - 没绑定：不借用本机别的软件的机器人。专属机器人已经登录好（比如上次创建到一半退出）就补绑定，否则等用户在「设置 → 办公集成」点飞书的「登录」创建
   * - 绑定了但没设「允许的用户」：用这个机器人登录的本人补上（只有你自己能驱动它）再启动
   */
  async ensureChannel(): Promise<void> {
    const cfg = this.cfg;
    if (this.lark || this.ensuring) return;
    if (cfg?.autoStart === false) return;
    if (cfg && autoStartDecision(cfg).start) {
      this.start();
      return;
    }
    this.ensuring = true;
    try {
      const st = await larkStatus(this.deps.cliSpec("lark"));
      if (!st.openId || !st.botReady) {
        this.deps.log("飞书通道还没启动：还没有 M-Harness 专属的飞书机器人");
        return;
      }
      const b = this.bindLark(st.openId); // 保存后会按新配置自动启动
      if (b.ok) this.deps.log("已绑定 M-Harness 专属飞书机器人，并把你自己加进「允许的用户」，飞书通道自动启动");
    } finally {
      this.ensuring = false;
    }
  }

  /** 打开软件时：用你自己的飞书机器人给你本人发一条「已上线」。没配飞书 / 关了开关 / 发不出去都只记一行日志，不影响使用 */
  async onlineNotice(version: string): Promise<void> {
    const cfg = this.cfg;
    if (!cfg || !isBound(cfg)) return; // 没绑定自己的机器人时不发，免得借本机别的软件的机器人
    try {
      const r = await sendOnlineNotice(cfg, { version, host: os.hostname(), at: new Date() }, (a, s) => runOnce(cfg, a, s));
      this.deps.log(r.sent ? `已在飞书里提醒你「M-Harness 已上线」（${r.to}）` : `没有发「已上线」提醒：${r.reason}`);
    } catch (e: any) {
      this.deps.log(`没有发「已上线」提醒：${e?.message ?? e}`);
    }
  }
}
