import { replyModeOf, type TaskGroupBinding } from "../../src/channels/group-task";
import type { IncomingMessage } from "../../src/channels/types";

/**
 * 群消息派发记账——从 backend.ts 渐进拆出的第七块（M6 通道分区第二块）。
 * 管「群里的话转交给界面任务对话」这一段的在途登记：派发登记 + 8 秒接单超时、
 * 界面的 ack/drop 回执、被 run() 取走开跑。界面没就绪/8 秒内没人接就返回 false，
 * 由会话在主进程里答（和拆出前一致）。只依赖就绪判断、向界面发消息、群回复模式配置三个注入点。
 */
export interface GroupDispatchDeps {
  /** 界面是否已加载好能接（没就绪直接不派） */
  ready: () => boolean;
  /** 把这条群消息发给界面（group:inbound，带 reqId 等回执） */
  sendInbound: (payload: Record<string, unknown>) => void;
  /** 配置里的群回复模式默认值（stream/whole），每次现读 */
  groupReply: () => "stream" | "whole" | undefined;
}

/** 派出去后在途登记的形状（run() 取走它继续：发卡片、流式回复、群里审批都靠这份） */
export interface PendingGroupMsg {
  msg: IncomingMessage;
  mode: "stream" | "whole";
  ack: (ok: boolean) => void;
  at: number;
  /** 任务名：卡片标题用 */
  title?: string;
}

/** 界面接单的等待上限：超过就当没人接，消息回主进程自答 */
const ACCEPT_TIMEOUT_MS = 8000;
/** 派出去一直没被取走的登记留多久（任务删了/界面重载过后兜底清理，免得越攒越多） */
const PENDING_TTL_MS = 6 * 3600_000;

export class GroupDispatchBook {
  private pending = new Map<string, PendingGroupMsg>();

  constructor(private deps: GroupDispatchDeps) {}

  /**
   * 群主在需求群里说话：登记后发给界面里这个任务自己的对话去跑（带任务全部上下文、产物、工具），
   * 跑的时候由 run() 把过程 / 结果发回群里。界面没加载好、8 秒内没人接（或界面说接不了）就返回 false，由会话在主进程里答。
   */
  async dispatch(b: TaskGroupBinding, msg: IncomingMessage): Promise<boolean> {
    if (!this.deps.ready()) return false;
    // 派出去很久都没开跑的（任务被删了、界面重载过）清掉，免得越攒越多
    for (const [k, v] of this.pending) if (Date.now() - v.at > PENDING_TTL_MS) this.pending.delete(k);
    const reqId = `g${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const ok = await new Promise<boolean>(resolve => {
      const timer = setTimeout(() => resolve(false), ACCEPT_TIMEOUT_MS);
      this.pending.set(reqId, {
        msg,
        mode: replyModeOf(b, this.deps.groupReply()),
        title: b.title,
        at: Date.now(),
        ack: v => (clearTimeout(timer), resolve(v)),
      });
      this.deps.sendInbound({ reqId, taskId: b.taskId, text: msg.text, ...(msg.guest ? { guest: true, from: msg.userName ?? "" } : {}), ...(msg.fromBot ? { fromBot: true, from: msg.userName ?? "" } : {}), ...(msg.context ? { context: msg.context } : {}), ...(msg.images?.length ? { images: msg.images } : {}) });
    });
    if (!ok) this.pending.delete(reqId);
    return ok;
  }

  /** 界面回复：这条群消息接了没有、前面有任务在跑要不要排队。已超时被自己接手则返回 false，界面别重跑同一条 */
  ack(reqId: string, ok: boolean, queued: boolean): boolean {
    const p = this.pending.get(reqId);
    if (!p) return false;
    p.ack(ok);
    if (ok && queued) void p.msg.reply("收到，前面这个任务还在进行，做完就处理你这条。").catch(() => {}); // 通知类失败不能打断主流程，失败下次再发
    return ok;
  }

  /** 界面接了又没法处理（排队期间任务被删了等）：从登记里去掉并告诉群里一声 */
  drop(reqId: string, why: string): void {
    const p = this.pending.get(reqId);
    if (!p) return;
    this.pending.delete(reqId);
    void p.msg.reply(why).catch(() => {}); // 通知类失败不能打断主流程，失败下次再发
  }

  /** run() 开跑时取走登记（取走即从在途列表去掉，防重复接）；不存在返回 undefined */
  take(reqId: string): PendingGroupMsg | undefined {
    const p = this.pending.get(reqId);
    if (p) this.pending.delete(reqId);
    return p;
  }

  /** 在途登记数（排查/测试用） */
  get size(): number {
    return this.pending.size;
  }
}
