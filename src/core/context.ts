import type { Emit, Msg, ToolSpec } from "./types";

/**
 * 粗略 token 估算：ASCII（代码 / 英文 / JSON）约 3.2 字符/token，非 ASCII（中文等）约 1 字符 1 token。
 *
 * 以前 ASCII 按 4 字符/token 估，实测 API 用量后（opencode / DeepSeek 这类对代码、diff、JSON
 * 通常只有 2~3 字符/token）整体低估约 1.9 倍，再叠上没算进预算的「工具定义」，
 * 24k 的上下文预算实际每步发出去 60k~130k token —— 所以估算必须保守一点。
 */
export function estimateTokens(text: string): number {
  let ascii = 0;
  let other = 0;
  for (const ch of text ?? "") (ch.charCodeAt(0) < 128 ? ascii++ : other++);
  return Math.ceil(ascii / 3.2) + other;
}

export function messagesTokens(msgs: Msg[]): number {
  return msgs.reduce((n, m) => {
    let t = estimateTokens(m.content) + 4;
    if (m.reasoning) t += estimateTokens(m.reasoning);
    if (m.toolCalls) t += estimateTokens(JSON.stringify(m.toolCalls));
    return n + t;
  }, 0);
}

/** 一条工具定义（名字 + 说明 + 参数 schema）发给模型时大概占多少 token */
export function toolSpecTokens(t: ToolSpec): number {
  const schema = t.jsonSchema ? JSON.stringify(t.jsonSchema) : "{}";
  return estimateTokens(t.name) + estimateTokens(t.description ?? "") + estimateTokens(schema) + 12;
}

/** 工具定义每次请求都随消息一起发出去，但它不经过 fit()，必须单独算进预算 */
export function toolsTokens(tools: ToolSpec[]): number {
  return tools.reduce((n, t) => n + toolSpecTokens(t), 0);
}

/** 多轮回传时思考链太长会拖慢每一步；保留末尾一段够 DeepSeek 等「保留式思考」续写 */
export const MAX_HISTORY_REASONING = 2500;

export function trimReasoning(s: string | undefined, max = MAX_HISTORY_REASONING): string | undefined {
  if (!s) return undefined;
  const t = s.trim();
  if (t.length <= max) return t;
  return `…[思考已截断 ${t.length - max} 字]…\n` + t.slice(-max);
}

/** 落盘 / 回传给下一轮的历史：压短 assistant.reasoning，避免会话越聊越慢 */
export function slimMessagesForHistory(msgs: Msg[], maxReasoning = 1500): Msg[] {
  return msgs.map(m => {
    if (m.role !== "assistant" || !m.reasoning) return m;
    const reasoning = trimReasoning(m.reasoning, maxReasoning);
    if (!reasoning) {
      const { reasoning: _drop, ...rest } = m;
      return rest;
    }
    if (reasoning === m.reasoning) return m;
    return { ...m, reasoning };
  });
}

/**
 * 工作过程里系统注入的「控制指令」（步数用完 / 重复调用时的收尾提示）：只用于当时那一轮，不属于对话内容。
 * 绝不能进会话历史——一旦存进去，后面每轮模型都会看到「这次不能再调用任何工具了」，以为自己没工具、动不了手（2026-12-16 实际踩到）。
 */
const CONTROL_HINT = /^【(?:探索预算已用完|步数已用完|这一轮先停在这里|你在重复同样的调用|步数提醒)/;

export function dropControlHints(msgs: Msg[] | undefined): Msg[] {
  if (!msgs?.length) return msgs ?? [];
  return msgs.filter(m => !(m.role === "user" && CONTROL_HINT.test(String(m.content ?? ""))));
}

/**
 * 去掉末尾「assistant 已发起 toolCalls、但 tool 结果还不齐」的半截。
 * 中断时偶发，若原样进历史，下一轮 API 会拒收整段对话。
 */
export function sanitizeIncompleteToolPairs(msgs: Msg[]): Msg[] {
  const out = msgs.slice();
  for (;;) {
    if (!out.length) return out;
    const last = out[out.length - 1];
    if (last.role === "assistant" && (last.toolCalls?.length ?? 0) > 0) {
      out.pop();
      continue;
    }
    if (last.role !== "tool") return out;
    let i = out.length - 1;
    while (i >= 0 && out[i].role === "tool") i--;
    const asst = i >= 0 ? out[i] : undefined;
    const got = out.length - 1 - i;
    const need = asst?.role === "assistant" ? (asst.toolCalls?.length ?? 0) : 0;
    if (asst?.role === "assistant" && need > 0 && got < need) {
      out.length = i;
      continue;
    }
    return out;
  }
}

export interface CompactHistoryOptions {
  /** 最近几组「工具调用 + 结果」过程留着（更早的只留文字结论） */
  keepToolGroups?: number;
  /** 保留的工具调用参数最多留多少字符 */
  toolArgsChars?: number;
  /** 保留的工具结果最多留多少字符 */
  toolOutChars?: number;
  /** 每条 user / assistant 正文最多留多少字符 */
  textChars?: number;
}

const clip = (s: string, max: number): string => {
  const t = s ?? "";
  if (t.length <= max) return t;
  // 头部和尾部都留：任务提示的「用户问题」通常在末尾
  const head = Math.floor(max * 0.6);
  const tail = max - head - 20;
  return `${t.slice(0, head)}\n…[省略 ${t.length - max} 字]…\n${t.slice(-tail)}`;
};

function clipArgs(args: unknown, max: number): unknown {
  if (args === null || typeof args !== "object") return typeof args === "string" ? clip(args, max) : args;
  try {
    const s = JSON.stringify(args);
    if (s.length <= max) return args;
    const out: Record<string, unknown> = {};
    const rec = args as Record<string, unknown>;
    let left = max;
    for (const k of Object.keys(rec)) {
      const v = rec[k];
      const sv = typeof v === "string" ? v : JSON.stringify(v ?? null);
      if (sv.length + 20 <= left) {
        out[k] = v;
        left -= sv.length + 20;
      } else if (left > 20) {
        out[k] = clip(sv, left - 8);
        left = 0;
      } else {
        out[k] = "…";
      }
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * 下一轮带给模型的历史：留住「每轮问了什么、最后答了什么」和最近几组工具动作，
 * 把成百上千条工具输出 / 思考链压掉。
 *
 * 为什么要这么压：一轮做 80~100 次工具调用的输出全进历史后，下一轮一开始就几万 token，
 * fit() 只能把整轮（连最终结论）一起裁掉；模型看不到上一轮查到的结论，只能从头再查一遍。
 */
export function compactHistory(msgs: Msg[], opts: CompactHistoryOptions = {}): Msg[] {
  const keepGroups = Math.max(0, opts.keepToolGroups ?? 3);
  const argsMax = opts.toolArgsChars ?? 160;
  const outMax = opts.toolOutChars ?? 400;
  const textMax = opts.textChars ?? 4000;

  // 标出工具组：assistant(toolCalls) + 紧随的 tool 消息
  const groups: Array<{ ai: number; end: number }> = [];
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i]!;
    if (m.role === "assistant" && m.toolCalls?.length) {
      let end = i + 1;
      while (end < msgs.length && msgs[end]!.role === "tool") end++;
      groups.push({ ai: i, end });
      i = end - 1;
    }
  }
  const keep = new Set(groups.slice(groups.length - keepGroups).map(g => g.ai));
  const groupByStart = new Map(groups.map(g => [g.ai, g]));

  const out: Msg[] = [];
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i]!;
    if (m.role === "tool") continue; // 单独出现的 tool 消息（已被丢组的）不要
    if (m.role === "assistant" && m.toolCalls?.length) {
      const g = groupByStart.get(i)!;
      if (!keep.has(i)) {
        // 旧工具组丢掉，只保留它当时说的话
        if (m.content?.trim()) out.push({ role: "assistant", content: clip(m.content, textMax) });
        i = g.end - 1;
        continue;
      }
      const { reasoning: _r, contentBlocks: _cb, ...rest } = m;
      const reasoning = trimReasoning(m.reasoning, 400);
      out.push({
        ...rest,
        content: clip(m.content ?? "", textMax),
        ...(reasoning ? { reasoning } : {}),
        toolCalls: m.toolCalls.map(c => ({ id: c.id, name: c.name, args: clipArgs(c.args, argsMax) })),
      });
      for (let k = i + 1; k < g.end; k++) {
        const tm = msgs[k]!;
        out.push({ role: "tool", toolCallId: tm.toolCallId, content: clip(tm.content ?? "", outMax) });
      }
      i = g.end - 1;
      continue;
    }
    if (m.role === "assistant") {
      const { reasoning: _r, contentBlocks: _cb, ...rest } = m;
      const content = clip(m.content ?? "", textMax);
      if (!content.trim() && !rest.toolCalls?.length) continue;
      out.push({ ...rest, content });
      continue;
    }
    if (m.role === "system") continue; // 省略说明这类提示不带给下一轮
    out.push({ ...m, content: clip(m.content ?? "", textMax) });
  }
  return out;
}

/**
 * 这一轮要不要把 messages 写入会话历史。
 * 中断 / 失败也要留下已跑过的工具过程，否则用户点「继续」等于重新开始。
 */
export function shouldPersistRunHistory(reason: string, messages: Msg[]): boolean {
  if (reason === "final" || reason === "max_steps") return true;
  if (reason !== "aborted" && reason !== "error") return false;
  return messages.some(
    m =>
      m.role === "tool" ||
      (m.role === "assistant" && (!!m.toolCalls?.length || !!m.content?.trim() || !!m.reasoning?.trim())),
  );
}

/** 运行结束后的会话历史：有进度就留下（压成紧凑版、去掉半截 tool 组），否则保持原历史 */
export function historyAfterRun(reason: string, messages: Msg[] | undefined, prev: Msg[]): Msg[] {
  const msgs = messages ?? [];
  if (!shouldPersistRunHistory(reason, msgs)) return prev;
  return sanitizeIncompleteToolPairs(compactHistory(dropControlHints(slimMessagesForHistory(msgs))));
}

export function truncate(s: string, max: number): string {
  if (s.length <= max) return s;
  const marker = `\n…[已截断 ${s.length - max} 字符]…\n`;
  const room = Math.max(16, max - marker.length);
  const head = Math.floor(room * 0.7);
  const tail = room - head;
  return `${s.slice(0, head)}${marker}${s.slice(-tail)}`;
}

export interface ContextOptions {
  /** 上下文 token 预算（含消息 + 工具定义） */
  maxTokens: number;
  /** 工具输出单条上限（字符） */
  maxToolOutput?: number;
  /**
   * 超预算时至少保住最近几轮「user 起头的回合」（默认 2 = 上一轮问答 + 当前这一问）。
   * 避免短追问把刚聊完的内容裁光，模型只好去仓库里重新摸一遍。
   */
  keepRecentTurns?: number;
  /** 工具定义（API tools）占的 token：每次请求都带，不经过 fit，要从预算里扣掉 */
  reserveTokens?: number;
  /** 最近几条工具输出保持完整（更早的优先压成占位）；默认 3 */
  keepRecentToolResults?: number;
}

const OMIT_NOTE = "（为控制上下文长度，已省略";

/** 把一条工具输出压成占位：留开头一点点 + 说明是哪次调用、原文多长、怎么取回 */
function stubTool(m: Msg, keep: number, label?: string): Msg {
  const c = m.content ?? "";
  const head = c.slice(0, keep).replace(/\s+$/, "");
  return {
    ...m,
    content: `${head}\n…[早前工具输出已省略 ${c.length - keep} 字${label ? `（${label}）` : ""}；需要再看请重新调用该工具或用 read_tool_output]`,
  };
}

/**
 * 上下文管理：
 * 1. 保留 system 与当前这一问的 user 消息；
 * 2. 预算 = maxTokens - 工具定义占用的 token；
 * 3. 超预算时依次：轻压思考链 → 丢更早的整回合（至少保 keepRecentTurns 轮）→
 *    把「早前的工具输出」缩成占位（最近几条保持完整）→ 丢掉最早的整组「工具调用 + 结果」→
 *    最后才把最近的工具输出也缩掉、思考链清掉；
 * 4. 同一个回合里工具调用了上百次也能压进预算：这是之前 24k 预算实际发出 60k~130k 的根因；
 * 5. 工具消息始终与发起它的 assistant.toolCalls 成对，丢弃处插一条说明。
 */
export class ContextManager {
  constructor(private opts: ContextOptions, private emit?: Emit) {}

  get maxToolOutput() {
    return this.opts.maxToolOutput ?? 6000;
  }

  /** 裁剪时至少保住最近几轮 user 回合（含当前这一问） */
  get keepRecentTurns() {
    return Math.max(1, this.opts.keepRecentTurns ?? 2);
  }

  private get keepRecentToolResults() {
    return Math.max(0, this.opts.keepRecentToolResults ?? 3);
  }

  /** 留给消息的预算：总预算扣掉工具定义（工具定义不动，但它同样进请求） */
  private messagesBudget(): number {
    const max = this.opts.maxTokens;
    const reserve = Math.max(0, this.opts.reserveTokens ?? 0);
    // 兜底：工具定义再大也给消息留四分之一（至少 2000）
    const floor = Math.min(max, Math.max(2000, Math.floor(max * 0.25)));
    return Math.min(max, Math.max(floor, max - reserve));
  }

  fit(messages: Msg[]): Msg[] {
    const budget = this.messagesBudget();
    const before = messagesTokens(messages);
    if (before <= budget) return messages;

    // 开头的 system 保留；上一轮裁剪留下的省略说明先去掉，避免一层层累积
    const sys: Msg[] = [];
    let start = 0;
    while (start < messages.length && messages[start]!.role === "system") {
      const m = messages[start++]!;
      if (!String(m.content ?? "").startsWith(OMIT_NOTE)) sys.push(m);
    }
    const rest = messages.slice(start);
    const turns: Msg[][] = [];
    for (const m of rest) {
      if (m.role === "user" || turns.length === 0) turns.push([m]);
      else turns[turns.length - 1]!.push(m);
    }

    const keepTurns = this.keepRecentTurns;
    const keepTools = this.keepRecentToolResults;
    let work = turns.map(t => t.slice());
    let dropped = 0;
    const total = () => messagesTokens([...sys, ...work.flat()]);

    const trimReasoningAll = (max: number) => {
      work = work.map(t =>
        t.map(m => (m.role === "assistant" && m.reasoning && m.reasoning.length > max + 60 ? { ...m, reasoning: trimReasoning(m.reasoning, max) } : m)),
      );
    };
    const toolRefs = (): Array<{ t: number; i: number; m: Msg; label?: string }> => {
      const out: Array<{ t: number; i: number; m: Msg; label?: string }> = [];
      work.forEach((turn, ti) => {
        let label: string | undefined;
        turn.forEach((m, i) => {
          if (m.role === "assistant" && m.toolCalls?.length) {
            label = m.toolCalls
              .map(c => `${c.name} ${clip(JSON.stringify(c.args ?? {}), 80)}`)
              .join(" / ")
              .slice(0, 120);
          }
          if (m.role === "tool") out.push({ t: ti, i, m, label });
        });
      });
      return out;
    };
    /** 把较早的工具输出压缩（保留最近 keepN 条完整）：返回是否改动过 */
    const shrinkOldToolOutputs = (maxLen: number, keepN: number): boolean => {
      const refs = toolRefs();
      const cutoff = refs.length - keepN;
      let did = false;
      for (let k = 0; k < cutoff && total() > budget; k++) {
        const r = refs[k]!;
        if ((r.m.content ?? "").length <= maxLen + 80) continue;
        work[r.t]![r.i] = stubTool(r.m, maxLen, r.label);
        did = true;
      }
      return did;
    };
    const shrinkAllToolOutputs = (maxLen: number): boolean => {
      let did = false;
      for (const r of toolRefs()) {
        if (total() <= budget) break;
        if ((r.m.content ?? "").length <= maxLen + 80) continue;
        // 重新定位（work 里的下标可能没变，但引用要按当前数组取）
        work[r.t]![r.i] = stubTool(work[r.t]![r.i]!, maxLen, r.label);
        did = true;
      }
      return did;
    };
    const countToolGroups = () => work.reduce((n, t) => n + t.filter(m => m.role === "assistant" && m.toolCalls?.length).length, 0);
    /** 丢掉最早的一整组「工具调用 + 结果」（至少留最后一组） */
    const dropOldestToolGroup = (): boolean => {
      if (countToolGroups() <= 1) return false;
      for (let ti = 0; ti < work.length; ti++) {
        const turn = work[ti]!;
        const gi = turn.findIndex(m => m.role === "assistant" && m.toolCalls?.length);
        if (gi < 0) continue;
        let end = gi + 1;
        while (end < turn.length && turn[end]!.role === "tool") end++;
        dropped += end - gi;
        turn.splice(gi, end - gi);
        return true;
      }
      return false;
    };

    // 1) 思考链先轻压
    trimReasoningAll(800);

    // 2) 丢更早的整回合，至少保住最近 keepTurns 轮（上一轮问答 + 当前这一问）
    while (work.length > keepTurns && total() > budget) {
      dropped += work.shift()!.length;
    }

    // 3) 同一回合里工具调用太多：早前的工具输出先压成占位（最近几条保持完整）
    if (total() > budget) shrinkOldToolOutputs(1000, keepTools);
    if (total() > budget) shrinkOldToolOutputs(260, keepTools);

    // 4) 仍超：丢掉最早的整组「工具调用 + 结果」，文字结论保留
    while (total() > budget && dropOldestToolGroup()) {
      /* keep dropping */
    }

    // 5) 仍超：思考链压到 300；再不行连最近的工具输出也压
    if (total() > budget) trimReasoningAll(300);
    if (total() > budget) shrinkAllToolOutputs(1500);
    if (total() > budget) shrinkAllToolOutputs(400);

    // 6) 最后手段：丢回合到只剩当前这一问
    while (work.length > 1 && total() > budget) {
      dropped += work.shift()!.length;
    }

    const note: Msg[] =
      dropped > 0
        ? [
            {
              role: "system",
              content: `${OMIT_NOTE}更早的 ${dropped} 条历史消息；下面仍保留最近对话，请据此理解「这个 / 上面 / 都改了吗」等指代，不要因为省略就整仓重查。）`,
            },
          ]
        : [];
    const out = [...sys, ...note, ...work.flat()];
    const after = messagesTokens(out);
    // 没压掉任何东西（比如只剩一条超长 user 提示，无处可压）：不要发一条「39473 → 39473、丢弃 0 条」的空提示，
    // 否则界面每步都刷一遍「上下文压缩」，看着像在反复空转
    if (dropped === 0 && after >= before) return messages;
    this.emit?.({ type: "context_trim", before, after, dropped });
    return out;
  }
}
