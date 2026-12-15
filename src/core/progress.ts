import type { Emit, ProgressKind } from "./types";

/**
 * 流式思考 / 正文往往一个字一条：若每条都 emit → IPC → 渲染，主进程和界面都会被打满。
 * 同类增量先攒着，隔一小段时间合并发出；状态 / 工具 / 错误立刻发。
 */
export function coalesceProgress(emit: Emit, intervalMs = 50): {
  push: (line: string, kind?: ProgressKind) => void;
  flush: () => void;
} {
  let buf = "";
  let kind: ProgressKind | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const flush = () => {
    if (timer) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (!buf) return;
    const line = buf;
    const k = kind;
    buf = "";
    kind = undefined;
    emit({ type: "agent_progress", line, ...(k ? { kind: k } : {}) });
  };

  return {
    flush,
    push(line, k) {
      const coalesce = !k || k === "text" || k === "thinking";
      if (!coalesce) {
        flush();
        emit({ type: "agent_progress", line, kind: k });
        return;
      }
      if (kind && k && kind !== k) flush();
      kind = k ?? kind ?? "text";
      buf += line;
      if (!timer) timer = setTimeout(flush, intervalMs);
    },
  };
}
