/** 排队消息里和「改文字」有关的部分（纯函数，方便测试） */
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
