import type { ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import type { HarnessConfig } from "../config";
import { spawnCli } from "../tools/cli-spawn";
import { chunkText, type IncomingMessage } from "./types";
import { ReplyStream, type CardMeta, type StreamHandle, type StreamIO } from "./stream";
import type { ApprovalCardIO } from "./group-task";
import { approvalCard, approvalDoneCard, askCard, askDoneCard, parseCardAction, progressCard, type CardAction } from "./cards";
import type { AskCardIO } from "./ask-gate";
import { MAX_FILES, MAX_IMAGES, TIMEOUT_CODE, withRetry, downloadResource, explainFeishuError, fetchChatContext, fetchMessage, parseAttachments, parseJsonLoose, quoteBlock, quoteLimiter, type Exec } from "./feishu-api";
import { decodeCliText } from "../models/cli-check";

/** 群里提问做得比较久才另发一条 @ 提问人的提醒（改卡片不会推送；很快就答完的，人还在看着，不用再打扰） */
const NOTIFY_AFTER_MS = 20_000;
/** 已处理的消息 id 记多久 / 最多记多少个（防重复处理；存盘后重启也认） */
const SEEN_TTL_MS = 6 * 3600_000;
const SEEN_MAX = 300;
/** 群聊上下文默认带最近多少条 */
const DEFAULT_CONTEXT = 20;
/** 提问人的 open_id 才能 @（别的通道 / 老格式的 id 不 @） */
const asAt = (sender: string, isGroup: boolean): string | undefined => (isGroup && /^ou_[A-Za-z0-9]+$/.test(sender) ? sender : undefined);

export type LarkCliCfg = NonNullable<HarnessConfig["channels"]["larkCli"]>;

const EVENT_KEY = "im.message.receive_v1";
const ACTION_KEY = "card.action.trigger";

/**
 * M-Harness 自己的飞书机器人用 lark-cli 的这个独立配置（profile）：和本机上别的软件（比如 Flowship）用的机器人互不相干，
 * 不会共用同一个机器人，也不会同一条消息被两个软件各回复一次。
 */
export const MH_PROFILE = "m-harness";

/** 这份配置是不是已经绑定了 M-Harness 自己的机器人（binArgs 里指定了专属 profile） */
export function isBound(cfg: Pick<LarkCliCfg, "binArgs"> | undefined): boolean {
  const a = cfg?.binArgs ?? [];
  const i = a.indexOf("--profile");
  return i >= 0 && a[i + 1] === MH_PROFILE;
}

/**
 * 打开软件时要不要自动启动飞书通道。
 * - 没绑定 M-Harness 自己的机器人：不启动（要先创建，不能借用本机别的软件的机器人）
 * - 没设「允许的用户 / 群」时不自动启动：否则任何人给机器人发消息都能驱动模型
 */
export function autoStartDecision(cfg: Pick<LarkCliCfg, "autoStart" | "allowUsers" | "allowChats" | "binArgs"> | undefined): { start: boolean; reason?: string } {
  if (!cfg) return { start: false };
  if (cfg.autoStart === false) return { start: false, reason: "已在设置里关闭「打开软件时自动启动」" };
  if (!isBound(cfg)) return { start: false, reason: "还没有绑定 M-Harness 自己的飞书机器人，请先点「一键创建智能体」" };
  if (!cfg.allowUsers?.length && !cfg.allowChats?.length) return { start: false, reason: "还没设置「允许的用户」，为避免被陌生人驱动，请先添加自己再手动启动" };
  return { start: true };
}

/**
 * 飞书 CLI 通道：用官方 lark-cli 的长连接收消息、发回复，无需公网地址，也不用自己管 appId/secret/加解密。
 *
 *   收：`lark-cli event consume im.message.receive_v1 --as bot`（NDJSON，stderr 打 ready 标记）
 *   发：`lark-cli im +messages-reply --message-id <om_xxx> --as bot --markdown -`（正文走 stdin，避免转义与注入）
 *
 * 身份、密钥全部由 lark-cli 自己的登录态管理（`lark-cli auth status` 里 bot 为 ready 即可）。
 */
export class LarkCliChannel {
  readonly name = "feishu-cli";

  private consumers = new Map<string, { child?: ChildProcessWithoutNullStreams; backoff: number }>();
  private stopped = false;
  private botOpenId?: string | null;
  /** 取 bot open_id 失败后的冷却到期时间：失败不永久记住 null，过一分钟重试 */
  private botOpenIdRetryAt = 0;
  private botOpenIdP?: Promise<string | null>;
  private botWarned = false;
  private seen = new Map<string, number>();
  private quoteOk = quoteLimiter();
  private contextOk = quoteLimiter();
  private contextWarned = false;
  private botCtxRetryAt = 0;

  constructor(
    private cfg: LarkCliCfg,
    private log: (s: string) => void = console.log,
    /** 测试时可替换：执行一次 lark-cli 子命令并返回 stdout */
    private exec: Exec = withRetry((a, s, cwd) => runOnce(cfg, a, s, cwd), l => log(l)),
    /** attachDir：群里发来的图片 / 文件下载到哪（不给就不读附件） */
    private opts: { attachDir?: string; stateFile?: string } = {},
  ) {
    this.loadSeen();
  }

  /** onAction：点了卡片上的按钮（确认 / 取消）时回调；不给就不监听卡片事件 */
  start(onMessage: (m: IncomingMessage) => void, onAction?: (a: CardAction) => void): void {
    this.stopped = false;
    this.spawnConsumer(EVENT_KEY, ev => void this.handleEvent(ev, onMessage).catch(e => this.log(`[feishu-cli] 处理事件失败：${e?.message ?? e}`)));
    if (onAction && this.cfg.card !== false) {
      this.spawnConsumer(ACTION_KEY, ev => {
        const a = parseCardAction(ev);
        if (a) onAction(a);
      });
    }
  }

  stop(): void {
    this.stopped = true;
    // 不要 kill -9：让 consume 自己清理服务端订阅。关闭 stdin 即触发优雅退出，兜底再发 SIGTERM
    for (const { child: c } of this.consumers.values()) {
      if (!c) continue;
      try {
        c.stdin.end();
      } catch {
        /* ignore */
      }
      setTimeout(() => {
        if (c.exitCode === null) c.kill("SIGTERM");
      }, 3000).unref();
    }
  }

  private spawnConsumer(key: string, onEvent: (ev: any) => void) {
    // 已有活着的 consumer 就别再起一个（start 被重复调用时防双开，两份订阅会互相抢消息；旧的死掉后由它自己的 close 处理重连）
    const alive = this.consumers.get(key)?.child;
    if (alive && alive.exitCode === null && alive.signalCode === null) return;
    const slot = this.consumers.get(key) ?? { backoff: 2000 };
    this.consumers.set(key, slot);
    const args = [...this.cfg.binArgs, "event", "consume", key, "--as", "bot"];
    const child = spawnCli(this.cfg.bin, args);
    slot.child = child;
    let ready = false;
    let lastErr = "";

    // 无界 consume 会把 stdin EOF 当作退出信号，所以 stdin 保持打开、不写入
    child.stdin.on("error", () => {});

    readline.createInterface({ input: child.stderr }).on("line", line => {
      if (line.includes("[event] ready")) {
        ready = true;
        slot.backoff = 2000;
        this.log(`[feishu-cli] 长连接已就绪，等待${key === EVENT_KEY ? "消息" : "卡片点击"}（${key}）`);
      } else if (line.trim()) {
        lastErr = line;
        this.log(`[feishu-cli] ${line}`);
      }
    });

    readline.createInterface({ input: child.stdout }).on("line", line => {
      if (!line.trim()) return;
      let ev: any;
      try {
        ev = JSON.parse(line);
      } catch {
        return;
      }
      onEvent(ev);
    });

    child.on("error", e => {
      this.log(`[feishu-cli] 无法启动 ${this.cfg.bin}：${e.message}（检查 channels.larkCli.bin 是否指向 lark-cli）`);
    });

    child.on("close", code => {
      // stop() 之后重新 start() 时，旧子进程的 close 不能再触发重连（否则会多起一个 consumer）
      if (this.stopped || slot.child !== child) return;
      // 2 = 参数/校验错误（含"已有另一个 bus 在连接"），3 = 鉴权失败：重试没有意义
      if (code === 2 || code === 3) {
        this.log(`[feishu-cli] consume ${key} 退出码 ${code}，不再重试。${lastErr}${key === ACTION_KEY ? "\n  （卡片按钮点击收不到时，群里的确认仍可直接回复「确认 / 取消」）" : "\n  提示：执行 lark-cli auth status 检查 bot 身份；执行 lark-cli event stop --all 清理残留进程"}`);
        return;
      }
      const wait = slot.backoff;
      slot.backoff = Math.min(slot.backoff * 2, 30_000);
      this.log(`[feishu-cli] consume ${key} 退出（code=${code}${ready ? "" : "，未就绪"}），${wait / 1000}s 后重连`);
      setTimeout(() => !this.stopped && this.spawnConsumer(key, onEvent), wait).unref();
    });
  }

  async handleEvent(ev: any, onMessage: (m: IncomingMessage) => void): Promise<void> {
    if (ev.type && ev.type !== EVENT_KEY) return;
    const messageId: string | undefined = ev.message_id ?? ev.id;
    if (!messageId || this.isDuplicate(messageId)) return;

    const sender: string = ev.sender_id ?? "unknown";
    const isGroup = ev.chat_type === "group";
    const mentions: Array<{ id?: string; key?: string; name?: string }> = ev.mentions ?? [];
    const botId = await this.getBotOpenId();
    // 机器人（智能体）发的消息：默认忽略（防回环），但「群里明确 @ 到本机器人」时放行
    // （别的 harness 机器人找我们确认口径 / 交接任务，如江耳的Flowship @M-码上到），带严格限流防两机器人互聊。
    // 配置 botMentions=false 则一律忽略机器人消息。
    const isBotSender = ev.sender_type === "bot" || ev.sender_type === "app";
    if (isBotSender) {
      if (this.cfg.botMentions === false) return;
      if (!isGroup || !botId) return; // 单聊里的机器人消息不接
      if (sender === botId) return; // 自己（防回环）
      if (!mentions.some(m => m.id === botId)) return; // 必须明确 @ 到本机器人
      if (!this.botMentionAllowed(`${ev.chat_id ?? ""}:${sender}`)) {
        this.log(`[feishu-cli] 机器人 ${sender} 短时间内 @ 太多次，已忽略（防互聊循环）`);
        return;
      }
    }
    this.lastInboundAt = Date.now(); // 收到过真人消息（测试机器人时用来判断「收」是不是通的）

    if (this.cfg.allowChats.length && !this.cfg.allowChats.includes(ev.chat_id)) return;
    const isOwner = !this.cfg.allowUsers.length || this.cfg.allowUsers.includes(sender);
    // 访客：不在「允许的用户」里、但在群里 @ 了机器人的群成员（单聊里的陌生人仍然一律忽略）
    const guest = !isOwner;
    if (guest && (!isGroup || this.cfg.groupOpen === false)) return;

    if (isGroup && (this.cfg.groupRequireMention || guest)) {
      // 访客必须明确 @ 到机器人本身；拿不到机器人 id 时宁可不响应，也不能「任何 @ 都响应」
      const hit = botId ? mentions.some(m => m.id === botId) : !guest && mentions.length > 0;
      if (!hit) return;
    }

    // 群里的回复都 @ 提问人（单聊不用）；机器人发的就不 @ 回去，免得两个机器人你 @ 我我 @ 你转圈
    const at = isBotSender ? undefined : asAt(sender, isGroup);
    const reply = (text: string) => this.reply(messageId, text, at);
    if (guest && !this.guestAllowed(sender)) {
      await reply("提问太频繁了，请稍等一会儿再问。").catch(() => {});
      return;
    }

    const mt: string = ev.message_type ?? "text";
    if (!["text", "post", "image", "file"].includes(mt)) {
      await reply("暂时只支持文字、图片和文件消息。").catch(() => {});
      return;
    }

    // lark-cli 已把 @ 渲染成显示名（"@机器人名 你好"），去掉对机器人的 @
    let raw: string = String(ev.content ?? "");
    for (const m of mentions) {
      if (botId && m.id !== botId) continue;
      if (m.name) raw = raw.split(`@${m.name}`).join("");
      if (m.key) raw = raw.split(m.key).join("");
    }
    const att = parseAttachments(raw, mt);
    let text = att.text.trim();

    // 图片 / 文件：下载到本机，图片交给模型看，文件把路径告诉 AI
    const images: string[] = [];
    const notes: string[] = [];
    if ((att.images.length || att.files.length) && this.opts.attachDir) {
      const dir = this.opts.attachDir;
      let lost = 0;
      for (const k of att.images.slice(0, MAX_IMAGES)) {
        const f = await downloadResource(this.exec, this.cfg.binArgs, dir, messageId, k, "image").catch(() => undefined);
        if (f) images.push(f);
        else lost++;
      }
      for (const f of att.files.slice(0, MAX_FILES)) {
        const p = await downloadResource(this.exec, this.cfg.binArgs, dir, messageId, f.key, "file", f.name).catch(() => undefined);
        if (p) notes.push(`【群里发来的文件】${f.name}：${p}`);
        else lost++;
      }
      lost += Math.max(0, att.images.length - MAX_IMAGES) + Math.max(0, att.files.length - MAX_FILES);
      if (lost) notes.push(`（有 ${lost} 个附件没能读到：太大、数量超限或下载失败）`);
    } else if (att.images.length || att.files.length) {
      notes.push("（消息里带有图片 / 文件，但当前没有可用的附件目录，没能读取）");
    }
    if (images.length) notes.unshift(`【群里发来 ${images.length} 张图片，已附在这条消息里】`);

    // 引用（回复）的消息：把被引用的内容当参考数据带上
    const parent: string | undefined = typeof ev.parent_id === "string" && ev.parent_id ? ev.parent_id : undefined;
    let quote = "";
    if (parent && this.quoteOk()) {
      const q = await fetchMessage(this.exec, this.cfg.binArgs, parent).catch(() => undefined);
      if (q) quote = quoteBlock(q, parent);
    }

    if (!text && !images.length && !notes.length && !quote) return;
    if (!text) text = images.length ? "请看附图。" : "";
    text = [quote, text, ...notes].filter(Boolean).join("\n\n").trim();
    if (!text) return;

    // 群里的聊天记录：「这个 / 上面那个」这类话要结合前面的聊天才看得懂。读不到不影响回答
    const ctx = isGroup && typeof ev.chat_id === "string" ? await this.groupContext(ev.chat_id, messageId, sender) : { block: "" };
    const context = ctx.block;
    const userName = ctx.name ?? (typeof ev.sender_name === "string" && ev.sender_name ? ev.sender_name : undefined);

    onMessage({
      channel: this.name,
      conversationId: `feishu:${ev.chat_id}`,
      userId: sender,
      text,
      ...(context ? { context } : {}),
      ...(userName ? { userName } : {}),
      ...(images.length ? { images } : {}),
      reply,
      guest: guest || undefined,
      chatId: ev.chat_id,
      isGroup,
      react: emoji => this.react(messageId, emoji),
      sendImage: file => this.sendImage(messageId, file),
      stream: meta => this.openStream(messageId, meta, at),
      approvalCard: this.cfg.card === false ? undefined : this.approvalCardIO(messageId),
      askCard: this.cfg.card === false ? undefined : this.askCardIO(messageId),
    });
  }

  /** 读这个群最近的聊天记录，整理成给 AI 的一段；关了（groupContext=0）、限流、读不到都返回空串 */
  private async groupContext(chatId: string, currentId: string, sender: string): Promise<{ block: string; name?: string }> {
    const limit = this.cfg.groupContext ?? DEFAULT_CONTEXT;
    if (limit <= 0 || !this.contextOk()) return { block: "" };
    // 每个人的机器人权限不一样：机器人没开「读群消息」权限时会一直被拒，记住「改用你的登录身份读」，30 分钟后再试一次机器人（可能已经开了权限）
    const userOnly = Date.now() < this.botCtxRetryAt;
    const r = await fetchChatContext(this.exec, this.cfg.binArgs, chatId, { limit, excludeId: currentId, ...(userOnly ? { order: ["user" as const] } : {}) }).catch(e => ({ error: String(e?.message ?? e) }));
    if (!("error" in r)) this.botCtxRetryAt = r.as === "user" ? (userOnly ? this.botCtxRetryAt : Date.now() + 30 * 60_000) : 0;
    if ("error" in r) {
      if (!this.contextWarned) {
        this.contextWarned = true;
        this.log(`[feishu-cli] 读不到群里的聊天记录（不影响回答，只是 AI 看不到前文）：${r.error}\n  → 到飞书开放平台给机器人开通「获取群组中所有消息」权限（im:message.group_msg）并发布版本；或到设置 → 办公集成里重新点一次飞书「登录」，登录有效时会自动改用你的账号去读（只读这个群）`);
      }
      return { block: "" };
    }
    return { block: r.block, ...(r.names[sender] ? { name: r.names[sender] } : {}) };
  }

  /**
   * 回一张图片消息。lark-cli 的 --image 只认「相对 cwd 的路径」（绝对路径会被拒），
   * 所以把 cwd 设成图片所在目录、只传文件名。
   */
  async sendImage(messageId: string, file: string): Promise<boolean> {
    const name = path.basename(file);
    const r = await this.exec([...this.cfg.binArgs, "im", "+messages-reply", "--message-id", messageId, "--as", "bot", "--image", name.startsWith("-") ? `./${name}` : name], undefined, path.dirname(file));
    if (r.code !== 0) this.log(`[feishu-cli] 发图片失败：${(r.stderr || r.stdout).slice(0, 200)}`);
    return r.code === 0;
  }

  /** 最近一次收到真人消息的时间 */
  lastInboundAt?: number;

  private reactWarned = false;
  /** 给消息点个表情回应（收到 = Get，做完 = DONE）；失败（多半是机器人没开「消息表情回复」权限）只提示一次，不影响回复 */
  async react(messageId: string, emoji: "Get" | "DONE"): Promise<void> {
    try {
      const r = await this.exec(
        [...this.cfg.binArgs, "im", "reactions", "create", "--message-id", messageId, "--as", "bot", "--data", "-"],
        JSON.stringify({ reaction_type: { emoji_type: emoji } }),
      );
      if (r.code !== 0 && !this.reactWarned) {
        this.reactWarned = true;
        this.log(`[feishu-cli] 给消息点表情失败（不影响回复；可能机器人缺少「消息表情回复」权限 im:message.reactions:write_only）：${(r.stderr || r.stdout).slice(0, 200)}`);
      }
    } catch {
      /* 表情只是锦上添花 */
    }
  }

  /** 流式回复：先回一条「处理中」，之后编辑同一条消息；拿不到消息 id（没法编辑）就返回 undefined */
  async openStream(messageId: string, meta?: CardMeta, at?: string): Promise<StreamHandle | undefined> {
    const flag = this.cfg.replyFormat === "markdown" ? "--markdown" : "--text";
    const useCard = this.cfg.card !== false;
    const tag = at ? `<at user_id="${at}"></at> ` : "";
    // 编辑卡片不会推送：以前做得久了会另发一条短提醒。但答案卡片开头已经 @ 了提问人，再发一条是重复消息，
    // 所以改成默认不发；想要手机提醒的在配置里写 doneNotice: true。
    const done =
      at && this.cfg.doneNotice === true
        ? async (failed: boolean, ms: number) => {
            if (ms >= NOTIFY_AFTER_MS) await this.sendText(messageId, `${tag}${failed ? "这次没做完，原因见上面那条消息。" : "做完了，结果见上面那条消息。"}`, "--text");
          }
        : undefined;
    const s = new ReplyStream(
      useCard
        ? {
            // 卡片：蓝色「处理中」一直改到最终答案（变绿）；卡片发不出来 / 改不了就自动退回文字
            send: async (text, m) => (await this.sendCard(messageId, progressCard(text, false, false, m))) ?? (await this.sendText(messageId, text, flag)),
            edit: async (id, text, final, failed, m) => (await this.patchCard(id, progressCard(text, !!final, !!failed, m))) || (await this.editText(id, final ? tag + text : text, flag)),
            reply: text => this.reply(messageId, text, at),
            ...(done ? { done } : {}),
          }
        : this.textIO(messageId, flag, at, done),
      { meta: { ...(meta ?? {}), ...(at ? { at } : {}) } },
    );
    return (await s.start()) ? s : undefined;
  }

  private async sendText(messageId: string, text: string, flag: string): Promise<string | undefined> {
    const r = await this.exec([...this.cfg.binArgs, "im", "+messages-reply", "--message-id", messageId, "--as", "bot", flag, "-"], text);
    return r.code === 0 ? /"message_id"\s*:\s*"(om_[^"]+)"/.exec(r.stdout)?.[1] : undefined;
  }

  private async editText(id: string, text: string, flag: string): Promise<boolean> {
    return (await this.exec([...this.cfg.binArgs, "im", "+messages-edit", "--as", "bot", "--message-id", id, flag, "-"], text)).code === 0;
  }

  private textIO(messageId: string, flag: string, at?: string, done?: StreamIO["done"]): StreamIO {
    const tag = at ? `<at user_id="${at}"></at> ` : "";
    return {
      send: text => this.sendText(messageId, text, flag),
      edit: (id, text, final) => this.editText(id, final ? tag + text : text, flag),
      reply: text => this.reply(messageId, text, at),
      ...(done ? { done } : {}),
    };
  }

  private guestHits = new Map<string, number[]>();
  /** 机器人发送者被 @ 的限流（防两个机器人互相 @ 无限循环）：同一个机器人 10 分钟最多回 3 条、同一个群 10 分钟最多回 6 条 */
  private botHits = new Map<string, number[]>();
  private botMentionAllowed(key: string): boolean {
    const now = Date.now();
    const win = 10 * 60_000;
    const chat = key.split(":")[0] ?? "";
    const fresh = (k: string) => (this.botHits.get(k) ?? []).filter(t => now - t < win);
    const mine = fresh(key);
    const all = [...this.botHits.entries()].filter(([k]) => k.startsWith(`${chat}:`)).flatMap(([, v]) => v.filter(t => now - t < win));
    if (mine.length >= 3 || all.length >= 6) {
      this.botHits.set(key, mine);
      return false;
    }
    mine.push(now);
    this.botHits.set(key, mine);
    return true;
  }
  /** 访客限流：每人每分钟最多 guestRatePerMin 条（默认 6） */
  private guestAllowed(sender: string): boolean {
    const now = Date.now();
    const max = this.cfg.guestRatePerMin ?? 6;
    const hits = (this.guestHits.get(sender) ?? []).filter(t => now - t < 60_000);
    if (hits.length >= max) {
      this.guestHits.set(sender, hits);
      return false;
    }
    hits.push(now);
    this.guestHits.set(sender, hits);
    return true;
  }

  /** at：提问人的 open_id；给了就在第一段开头 @ 他（群里的回复用，会推送提醒） */
  async reply(messageId: string, text: string, at?: string): Promise<void> {
    const flag = this.cfg.replyFormat === "markdown" ? "--markdown" : "--text";
    const tag = at && /^ou_[A-Za-z0-9]+$/.test(at) ? `<at user_id="${at}"></at> ` : "";
    let first = true;
    for (const part of chunkText(text, 3500)) {
      const r = await this.exec(
        [...this.cfg.binArgs, "im", "+messages-reply", "--message-id", messageId, "--as", "bot", flag, "-"],
        first ? tag + part : part,
      );
      first = false;
      if (r.code !== 0) throw new Error(this.sendError("回复", r));
    }
  }

  /** 发送失败的报错：附上能认出来的原因和处理办法（被移出群 / 禁言 / 缺权限 …） */
  private sendError(what: string, r: { code: number; stdout: string; stderr: string }): string {
    const raw = (r.stderr || r.stdout).slice(0, 300);
    const why = explainFeishuError(r.stderr + r.stdout);
    return `lark-cli ${what}失败 code=${r.code} ${raw}${why ? `\n  → ${why.reason}。${why.hint}` : ""}`;
  }

  /** 发一张卡片（回复某条消息），返回卡片消息 id */
  private async sendCard(replyTo: string, card: string): Promise<string | undefined> {
    const r = await this.exec([...this.cfg.binArgs, "im", "+messages-reply", "--message-id", replyTo, "--as", "bot", "--msg-type", "interactive", "--content", card]);
    if (r.code !== 0) {
      this.log(`[feishu-cli] 发卡片失败，退回文字：${this.sendError("发卡片", r)}`);
      return undefined;
    }
    return /"message_id"\s*:\s*"(om_[^"]+)"/.exec(r.stdout)?.[1];
  }

  /** 改一张已发的卡片 */
  private async patchCard(messageId: string, card: string): Promise<boolean> {
    const r = await this.exec([...this.cfg.binArgs, "api", "PATCH", `/open-apis/im/v1/messages/${encodeURIComponent(messageId)}`, "--data", JSON.stringify({ content: card }), "--as", "bot"]);
    return r.code === 0;
  }

  /** 需要确认的动作：发一张带「确认 / 取消」按钮的卡片，结果出来后把按钮换成结论 */
  private approvalCardIO(messageId: string): ApprovalCardIO {
    return {
      open: async (token, prompt) => {
        const id = await this.sendCard(messageId, approvalCard(prompt, token));
        if (!id) return undefined;
        return (verdict, by) => void this.patchCard(id, approvalDoneCard(prompt, verdict, by)).catch(() => {});
      },
    };
  }

  /** AI 向主人提问：发一张带选项按钮的卡片，回答后把按钮换成结论 */
  private askCardIO(messageId: string): AskCardIO {
    return {
      open: async (token, q, index, total) => {
        const id = await this.sendCard(messageId, askCard(q, index, total, token));
        if (!id) return undefined;
        return (result, by) => void this.patchCard(id, askDoneCard(q.question, result, by)).catch(() => {});
      },
    };
  }

  private async getBotOpenId(): Promise<string | null> {
    if (this.botOpenId !== undefined) return this.botOpenId ?? null;
    // 失败后短时间内不重复调：不然每条消息都等一次超时；但也不能永久记住 null——启动时一次抖动会让
    // 群聊一直认不出 @ 机器人（访客 @ 永远得不到回应），所以 60s 后自动重试
    if (this.botOpenIdRetryAt && Date.now() < this.botOpenIdRetryAt) return null;
    if (this.botOpenIdP) return this.botOpenIdP;
    this.botOpenIdP = (async () => {
      try {
        const r = await this.exec([...this.cfg.binArgs, "api", "GET", "/open-apis/bot/v3/info", "--as", "bot"]);
        const j = r.code === 0 ? parseJsonLoose(r.stdout) : undefined;
        const id = j?.data?.open_id ?? j?.bot?.open_id;
        if (typeof id === "string" && id) {
          this.botOpenId = id;
          this.botOpenIdRetryAt = 0;
          return id;
        }
        throw new Error((r.stderr || r.stdout || `exit ${r.code}`).replace(/\s+/g, " ").slice(0, 160));
      } catch (e: any) {
        this.botOpenIdRetryAt = Date.now() + 60_000;
        if (!this.botWarned) {
          this.botWarned = true;
          this.log(`[feishu-cli] 取不到机器人 open_id（60 秒后自动重试；期间可能认不出群里的 @ 机器人）：${e?.message ?? e}`);
        }
        return null;
      } finally {
        this.botOpenIdP = undefined;
      }
    })();
    return this.botOpenIdP;
  }

  private isDuplicate(id: string): boolean {
    const now = Date.now();
    for (const [k, t] of this.seen) if (now - t > SEEN_TTL_MS) this.seen.delete(k);
    if (this.seen.has(id)) return true;
    this.seen.set(id, now);
    // 超出上限就丢最早的
    while (this.seen.size > SEEN_MAX) this.seen.delete(this.seen.keys().next().value as string);
    this.saveSeen();
    return false;
  }

  /** 重启后接着认：已处理过的消息 id 存盘，长连接重连 / 软件重启时飞书补推的旧消息不会再答一遍 */
  private loadSeen(): void {
    const f = this.opts.stateFile;
    if (!f) return;
    try {
      const j = JSON.parse(fs.readFileSync(f, "utf8"));
      const now = Date.now();
      for (const e of Array.isArray(j?.seen) ? j.seen : []) if (Array.isArray(e) && typeof e[0] === "string" && typeof e[1] === "number" && now - e[1] < SEEN_TTL_MS) this.seen.set(e[0], e[1]);
    } catch {
      /* 没有 / 损坏就当没有 */
    }
  }

  private saveTimer?: NodeJS.Timeout;
  private saveSeen(): void {
    const f = this.opts.stateFile;
    if (!f || this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined;
      try {
        fs.mkdirSync(path.dirname(f), { recursive: true });
        fs.writeFileSync(f, JSON.stringify({ seen: [...this.seen] }));
      } catch {
        /* 存不下不影响收发 */
      }
    }, 500);
    this.saveTimer.unref?.();
  }
}

/** 改消息 / 点表情这类应该很快的调用 15 秒没回就算卡住，其余 40 秒（卡住的 lark-cli 会堵住整条回复队列） */
export const callTimeoutMs = (args: string[]): number => (args.includes("PATCH") || args.includes("+messages-edit") || args.includes("reactions") ? 15_000 : 40_000);

export function runOnce(cfg: LarkCliCfg, args: string[], stdin?: string, cwd?: string, timeoutMs = callTimeoutMs(args)): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise(resolve => {
    const child = spawnCli(cfg.bin, args, cwd ? { cwd } : {});
    // 按块 += 字符串会把跨块切开的中文解坏（本机踩过的乱码同类）：先攒字节，结束时整段解码（UTF-8 优先、GBK 兜底）
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    const outText = () => decodeCliText(Buffer.concat(outChunks));
    const errText = () => decodeCliText(Buffer.concat(errChunks));
    let settled = false;
    const done = (r: { code: number; stdout: string; stderr: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(r);
    };
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* 已经退出 */
      }
      const err = errText();
      done({ code: TIMEOUT_CODE, stdout: outText(), stderr: `lark-cli 超时（${timeoutMs}ms）${err ? " " + err : ""}` });
    }, timeoutMs);
    timer.unref?.();
    child.stdout.on("data", d => outChunks.push(Buffer.from(d)));
    child.stderr.on("data", d => errChunks.push(Buffer.from(d)));
    child.on("error", e => done({ code: -1, stdout: outText(), stderr: e.message }));
    child.on("close", code => done({ code: code ?? -1, stdout: outText(), stderr: errText() }));
    child.stdin.on("error", () => {});
    child.stdin.end(stdin ?? "", "utf8");
  });
}
