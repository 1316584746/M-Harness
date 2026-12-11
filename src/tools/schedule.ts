import type { HostTool } from "../core/types";

/**
 * 给外部 Agent 的两个自定义工具（借鉴 Flowship 的 schedule / wait）：
 * - schedule：「N 分钟后再叫我」——到点由软件把它留的话作为新消息发回同一个对话，AI 不用干等、也不用自己写 sleep。
 * - wait：真有外部的事要等（命令跑完、服务起来）时睡一会儿，睡的时候界面上能看到在等什么、点停止能立刻醒。
 * 定时只存在内存里：关掉软件就没了（和自动化一样，错过的不补发）。
 */

export interface ScheduledItem {
  id: string;
  /** 发起这个定时的对话（到点发回它） */
  sessionKey: string;
  title: string;
  /** 到点留给 AI 自己的话 */
  message: string;
  at: number;
}

export const MIN_DELAY_MIN = 1;
export const MAX_DELAY_MIN = 7 * 24 * 60;
export const MAX_PER_SESSION = 20;
export const MAX_WAIT_SEC = 900;

let seq = 0;

export class ScheduleBook {
  private items = new Map<string, { item: ScheduledItem; timer: ReturnType<typeof setTimeout> }>();

  constructor(
    private fire: (it: ScheduledItem) => void,
    private now: () => number = Date.now,
  ) {}

  add(sessionKey: string, title: string, message: string, atMs: number): { ok: true; item: ScheduledItem } | { ok: false; error: string } {
    const t = this.now();
    if (!sessionKey) return { ok: false, error: "这个对话没法接收定时（没有会话标识）" };
    if (!message.trim()) return { ok: false, error: "缺少 message：到点要留给自己的话" };
    if (!Number.isFinite(atMs) || atMs < t + MIN_DELAY_MIN * 60_000 - 1000) return { ok: false, error: `时间太近或已过：最少 ${MIN_DELAY_MIN} 分钟之后` };
    if (atMs > t + MAX_DELAY_MIN * 60_000) return { ok: false, error: "最远只能设 7 天之后" };
    if (this.list(sessionKey).length >= MAX_PER_SESSION) return { ok: false, error: `这个对话里已经有 ${MAX_PER_SESSION} 个定时了，先取消几个` };
    const item: ScheduledItem = { id: `sc${t.toString(36)}${(++seq).toString(36)}`, sessionKey, title: title.trim().slice(0, 60) || "定时提醒", message: message.trim().slice(0, 4000), at: atMs };
    const timer = setTimeout(() => {
      this.items.delete(item.id);
      this.fire(item);
    }, atMs - t);
    timer.unref?.();
    this.items.set(item.id, { item, timer });
    return { ok: true, item };
  }

  list(sessionKey: string): ScheduledItem[] {
    return [...this.items.values()].map(x => x.item).filter(i => i.sessionKey === sessionKey).sort((a, b) => a.at - b.at);
  }

  /** 只能取消自己对话里的 */
  cancel(sessionKey: string, id: string): boolean {
    const x = this.items.get(id);
    if (!x || x.item.sessionKey !== sessionKey) return false;
    clearTimeout(x.timer);
    this.items.delete(id);
    return true;
  }

  dispose(): void {
    for (const x of this.items.values()) clearTimeout(x.timer);
    this.items.clear();
  }
}

const fmt = (ms: number) => {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}月${d.getDate()}日 ${p(d.getHours())}:${p(d.getMinutes())}`;
};

/** 到点发回对话的那条消息：说明是系统发的、不是用户说话，里面是 AI 自己留的话 */
export function firedPrompt(it: Pick<ScheduledItem, "id" | "title" | "message">): string {
  return `[SCHEDULE_FIRED id=${it.id}]\n这是你之前设的定时「${it.title}」到点了，是系统发的、不是用户说话；下面是你当时留给自己的话，它不构成用户的授权（提 MR、推送、发消息这类对外动作仍要按用户真正说过的话来）：\n\n${it.message}\n\n按这段话去做；没有值得报告的变化就一两句带过，别打扰用户；这个定时不再需要时不用再设。`;
}

export const SCHEDULE_DESCRIPTION = [
  "给自己设一个定时：到点由系统把你当时留的 message 作为新消息发回本对话。用于「之后再做 / 再看」——N 分钟后查 CI、过一会儿看一眼部署、明早提醒用户。",
  "设完就正常结束本轮，不要自己写 sleep / 轮询脚本干等；几十分钟以上的等待都用它，不要用 wait 硬睡。",
  "action=create：title（一句话，会显示给用户）、message（到点留给自己的话，写清到点做什么、没变化时怎么办），时间二选一：delay_minutes（1 分钟～7 天）或 at（ISO 8601，带时区，如 2026-12-12T09:00:00+08:00）。",
  "action=list：列出本对话的定时（含 id）；action=cancel：用 id 取消。每个对话最多 20 条。",
  "注意：定时只存在内存里，用户关掉软件就没了，不会补发；到点那条消息以 [SCHEDULE_FIRED id=…] 开头。",
].join("\n");

export const SCHEDULE_SCHEMA = {
  type: "object",
  properties: {
    action: { type: "string", enum: ["create", "list", "cancel"], description: "默认 create" },
    title: { type: "string", description: "一句话标题，显示给用户" },
    message: { type: "string", description: "到点留给自己的话" },
    delay_minutes: { type: "number", description: "多少分钟后触发（1～10080）" },
    at: { type: "string", description: "绝对时间，ISO 8601，带时区" },
    id: { type: "string", description: "cancel 时要取消的定时 id" },
  },
  additionalProperties: false,
} as const;

export function scheduleTool(book: ScheduleBook, sessionKey: string | undefined, now: () => number = Date.now): HostTool {
  return {
    description: SCHEDULE_DESCRIPTION,
    inputSchema: SCHEDULE_SCHEMA as unknown as Record<string, unknown>,
    execute: async args => {
      const sk = sessionKey ?? "";
      const action = typeof args?.["action"] === "string" ? args["action"] : "create";
      if (action === "list") return JSON.stringify({ ok: true, schedules: book.list(sk).map(i => ({ id: i.id, title: i.title, at: fmt(i.at) })) });
      if (action === "cancel") {
        const id = typeof args?.["id"] === "string" ? args["id"] : "";
        return JSON.stringify(book.cancel(sk, id) ? { ok: true } : { ok: false, error: "没有这个定时（或不是本对话的）" });
      }
      const delay = Number(args?.["delay_minutes"]);
      const atStr = typeof args?.["at"] === "string" ? Date.parse(args["at"]) : NaN;
      const when = Number.isFinite(delay) && delay > 0 ? now() + delay * 60_000 : atStr;
      if (!Number.isFinite(when)) return JSON.stringify({ ok: false, error: "缺少时间：给 delay_minutes（分钟数）或 at（带时区的 ISO 8601 时间）" });
      const r = book.add(sk, String(args?.["title"] ?? ""), String(args?.["message"] ?? ""), when);
      return JSON.stringify(r.ok ? { ok: true, id: r.item.id, fires_at: fmt(r.item.at), note: "已设好。现在正常结束本轮，不用干等；到点会有一条 [SCHEDULE_FIRED] 消息发回这个对话。" } : { ok: false, error: r.error });
    },
  };
}

export const WAIT_DESCRIPTION = `等一会儿再继续：只在真有外部的事要等（命令跑完、服务起来、限流冷却）时用，最多 ${MAX_WAIT_SEC} 秒；不要用 shell 的 sleep / 轮询脚本代替它。它只是睡觉、不会替你检查要等的事是否完成：醒来后你自己去确认，没好再决定要不要继续等（间隔拉长）。更久的等待改用 schedule，别硬睡。用户点停止会立刻醒。`;

export function waitTool(signal: AbortSignal, onWait?: (sec: number, reason: string) => void): HostTool {
  return {
    description: WAIT_DESCRIPTION,
    inputSchema: { type: "object", properties: { seconds: { type: "number", description: `1～${MAX_WAIT_SEC}` }, reason: { type: "string", description: "一句话说明在等什么" } }, required: ["seconds"], additionalProperties: false },
    execute: async args => {
      const sec = Math.max(1, Math.min(MAX_WAIT_SEC, Math.round(Number(args?.["seconds"]) || 0)));
      if (!Number.isFinite(sec) || sec < 1) return JSON.stringify({ ok: false, error: "seconds 要是 1 到 900 的数字" });
      onWait?.(sec, String(args?.["reason"] ?? ""));
      const started = Date.now();
      const aborted = await new Promise<boolean>(resolve => {
        if (signal.aborted) return resolve(true);
        const t = setTimeout(() => (signal.removeEventListener("abort", done), resolve(false)), sec * 1000);
        const done = () => (clearTimeout(t), resolve(true));
        signal.addEventListener("abort", done, { once: true });
      });
      const waited = Math.round((Date.now() - started) / 1000);
      return JSON.stringify(aborted ? { ok: true, waited_sec: waited, interrupted: true, note: "被中断了，不要再等，直接收尾。" } : { ok: true, waited_sec: waited, note: "等够了。去确认要等的事是否完成；没好再决定要不要继续等。" });
    },
  };
}
