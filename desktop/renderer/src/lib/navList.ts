/** 侧边栏列表：置顶 / 进行中 / 挂起（任务与普通对话共用排序规则） */

export function splitPinnedSuspended<T extends { id: string; pinned?: boolean; pinnedAt?: number; suspended?: boolean; updated: number; done?: boolean }>(
  list: T[],
): { pinned: T[]; open: T[]; suspended: T[]; done: T[] } {
  const done = list.filter(t => t.done);
  const live = list.filter(t => !t.done);
  const suspended = live.filter(t => t.suspended).sort((a, b) => b.updated - a.updated);
  const active = live.filter(t => !t.suspended);
  const pinned = active.filter(t => t.pinned).sort((a, b) => (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0) || b.updated - a.updated);
  const pinnedIds = new Set(pinned.map(t => t.id));
  const open = active.filter(t => !pinnedIds.has(t.id)).sort((a, b) => b.updated - a.updated);
  return { pinned, open, suspended, done };
}

/** 普通对话没有 done，只要前三栏 */
export function splitSessionNav<T extends { id: string; pinned?: boolean; pinnedAt?: number; suspended?: boolean; updated: number }>(
  list: T[],
): { pinned: T[]; open: T[]; suspended: T[] } {
  const { pinned, open, suspended } = splitPinnedSuspended(list);
  return { pinned, open, suspended };
}
