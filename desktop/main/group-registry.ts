import type { TaskGroupBinding } from "../../src/channels/group-task";
import type { TaskGroupBindingDTO } from "../shared/api";

/**
 * 群绑定登记——从 backend.ts 渐进拆出的第八块（M6 通道分区第三块）。
 * 管桌面端同步过来的「需求群 → 绑定任务」三份状态：按群查绑定（第一个生效）、
 * 同群绑了几个任务的标题清单、所有未完成任务（飞书里发 /任务 列出来选）。
 * 纯数据登记：只做过滤/排序/归一化，不碰通道与运行状态。
 */
export class GroupRegistry {
  private byGroup = new Map<string, TaskGroupBinding>();
  private open: TaskGroupBinding[] = [];
  /** 群 → 绑定在它上面的所有任务标题（一个群绑了好几个任务时，只有第一个生效，群里会提示） */
  private siblingTitles = new Map<string, string[]>();

  /**
   * 全量同步覆盖三份登记：先把列表归一化成未完成任务清单（按更新时间倒序），
   * 再按 groupId 建首绑映射并收集同群标题。脏数据（缺 taskId/title/groupId 的）直接跳过，不抛。
   */
  sync(list: TaskGroupBindingDTO[]): void {
    const m = new Map<string, TaskGroupBinding>();
    const sib = new Map<string, string[]>();
    // 所有没完成的任务（含没关联群的）：飞书里发 /任务 列出来给你选
    this.open = list
      .filter(b => b && typeof b.taskId === "string" && b.taskId && typeof b.title === "string")
      .sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0))
      .map(b => ({ groupId: typeof b.groupId === "string" ? b.groupId : "", taskId: b.taskId, title: b.title, briefing: String(b.briefing ?? ""), repos: Array.isArray(b.repos) ? b.repos : [], reply: b.reply, provider: b.provider, model: b.model }));
    for (const b of list) {
      if (!b || typeof b.groupId !== "string" || !b.groupId) continue;
      if (!m.has(b.groupId)) m.set(b.groupId, { ...b, repos: Array.isArray(b.repos) ? b.repos : [] });
      sib.set(b.groupId, [...(sib.get(b.groupId) ?? []), String(b.title ?? "")]);
    }
    this.byGroup = m;
    this.siblingTitles = sib;
  }

  /** 这个群绑的任务（同群多个只认第一个；没绑返回 undefined） */
  binding(chatId: string): TaskGroupBinding | undefined {
    return this.byGroup.get(chatId);
  }

  /** 这个群绑了的所有任务标题（没绑返回空数组） */
  siblings(chatId: string): string[] {
    return this.siblingTitles.get(chatId) ?? [];
  }

  /** 所有未完成任务（归一化后按更新时间倒序） */
  tasks(): TaskGroupBinding[] {
    return this.open;
  }
}
