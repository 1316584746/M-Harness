/** 排队消息里和「改文字 / 出队时机」有关的部分（纯函数，方便测试） */
/** 一轮对话的收尾原因（队列自动连发的门槛只认正常完成） */
export type QueueSettle = "final" | "aborted" | "error";

/**
 * 排队消息什么时候自动发下一条：只有上一轮正常完成（final）才自动发。
 * 用户点了停止（aborted）或这一轮出错（error）时不自动连发——排队消息原样保留在队列里，
 * 等用户看清情况后自己决定（立即发送 / 编辑 / 删除）。否则用户一停机，攒的几条会在不知不觉中
 * 被一条条自动发出去（网不好时还会接连失败），看起来像「全部没了」。学 Flowship 的底线：
 * 排队消息绝不静默丢失（它清队也要发 queue_failed 事件 + 出错时把未送达清单写进对话）。
 */
export const shouldAutoSendQueued = (settle: QueueSettle | undefined): boolean => settle === "final";

/** 队列被「保留、等待用户决定」状态：上一轮没正常完成、还有排队消息、当前也没在跑（界面据此提示） */
export function isQueuePaused(settle: QueueSettle | undefined, queuedCount: number, running: boolean): boolean {
  return queuedCount > 0 && settle !== undefined && !shouldAutoSendQueued(settle) && !running;
}

export interface EditableQueued {
  text: string;
  runInput?: string;
}

/**
 * 改排队中的一条：界面上的文字换成新的；发给 AI 的完整内容（runInput，前面可能带着库 / 任务的上下文，
 * 后面可能跟着附加产物）里，把原来那句话原地换成新的，上下文保持不变。
 * 新文字是空的、或和原来一样：不改。
 */
export function applyQueuedEdit<T extends EditableQueued>(m: T, text: string): T {
  const next = text.trim();
  if (!next || next === m.text) return m;
  const at = m.runInput ? m.runInput.lastIndexOf(m.text) : -1;
  const runInput = m.runInput && at >= 0 ? m.runInput.slice(0, at) + next + m.runInput.slice(at + m.text.length) : m.runInput;
  return { ...m, text: next, ...(runInput !== undefined ? { runInput } : {}) };
}
