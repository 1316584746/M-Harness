import type { HarnessEvent, Msg } from "../../../shared/api";

/** 单轮事件太多时界面和 localStorage 都会卡；完整过程在 trace 文件里 */
export const MAX_EVENTS_PER_TURN = 80;
export const MAX_STORED_REASONING = 4000;
export const MAX_STORED_TOOL_OUT = 12_000;
export const MAX_SESSIONS = 60;

/**
 * 压缩会话存档：流式思考/正文每个字一条事件，聊几次就能把 localStorage 撑到数 MB，
 * 开机 JSON.parse + 每次按键连带重渲染都会卡。已结束的轮次只留结构化事件；完整过程看 trace。
 */
export function slimEvents(events: HarnessEvent[], running: boolean): HarnessEvent[] {
  const out: HarnessEvent[] = [];
  for (const e of events) {
    if (e.type === "model_call") {
      out.push({ ...e, messages: [] });
      continue;
    }
    if (e.type === "agent_progress") {
      // 已结束：正文在 turn.text / model_reply，思考在 model_reply.reasoning，不必留流式碎片；但提问的发起/完成行要留着，答完后靠它在对话里回显问答（其余工具行照常丢，完整过程看 trace）
      if (!running) {
        if (e.kind === "tool" && /ask_user|answered/.test(e.line)) out.push(e);
        continue;
      }
      const last = out[out.length - 1];
      // 工具行（🔧 发起 / ✓ 完成）是离散的一对，相邻绝不能拼成一行：拼了界面配不上对、状态一直停在「运行中」，提问的问答卡就是这么回显不出来的。只合并正文/思考的流式碎片
      const TOOL_LINE = /^\s*(🔧|✓|✗)/;
      if (last?.type === "agent_progress" && (last.kind ?? "text") === (e.kind ?? "text") && e.kind !== "tool" && !TOOL_LINE.test(e.line) && !TOOL_LINE.test(last.line)) {
        out[out.length - 1] = { ...last, line: last.line + e.line };
        continue;
      }
      out.push(e);
      continue;
    }
    if (e.type === "model_reply") {
      const r = e.reply.message.reasoning;
      if (r && r.length > MAX_STORED_REASONING) {
        out.push({
          ...e,
          reply: { ...e.reply, message: { ...e.reply.message, reasoning: r.slice(0, MAX_STORED_REASONING) } },
        });
      } else {
        out.push(e);
      }
      continue;
    }
    // ask_user 的结果要在存档里回显完整问答记录，同 agent_progress 的保留口径：不截断（构造上有界，见 loop.ts）
    if (e.type === "tool_result" && e.name !== "ask_user" && e.output.length > MAX_STORED_TOOL_OUT) {
      out.push({ ...e, output: e.output.slice(0, MAX_STORED_TOOL_OUT) + "\n…[存档已截断]" });
      continue;
    }
    out.push(e);
  }
  if (out.length <= MAX_EVENTS_PER_TURN) return out;
  return [...out.slice(0, 15), ...out.slice(-(MAX_EVENTS_PER_TURN - 15))];
}

function slimHistory(history: Msg[] | undefined): Msg[] {
  if (!history?.length) return history ?? [];
  return history.map(m => {
    if (m.role !== "assistant" || !m.reasoning || m.reasoning.length <= 1500) return m;
    return { ...m, reasoning: m.reasoning.slice(-1500) };
  });
}

/** 存档 / 启动加载时共用 */
export function slim<
  T extends {
    history?: Msg[];
    turns: Array<{ status?: string; events: HarnessEvent[]; times?: number[] }>;
  },
>(ss: T[]): T[] {
  return ss.slice(0, MAX_SESSIONS).map(s => ({
    ...s,
    history: slimHistory(s.history),
    turns: s.turns.map(t => {
      const running = t.status === "running";
      const events = slimEvents(t.events, running);
      return {
        ...t,
        events,
        times: events.length === t.events.length ? t.times : undefined,
      };
    }),
  })) as T[];
}
