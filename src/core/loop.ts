import { ContextManager, dropControlHints, slimMessagesForHistory, truncate } from "./context";
import { Guardrails, denyAll, type Approver } from "./guardrails";
import type { Asker, Emit, HostTool, ModelAdapter, Msg, Provider, RunResult, Tool } from "./types";
import { newRunId } from "./trace";
import { ToolOutputStore } from "../tools/tool-output";
import type { PausableDeadline } from "./deadline";
import { AGENT_EFFICIENCY, AGENT_GUARDS } from "../prompt/agent-safety";
import { coalesceProgress } from "./progress";
import { displayText, materializeAssistantMessage } from "../models/reply-text";

export interface RunOptions {
  provider: Provider;
  tools: Tool[];
  system: string;
  input: string;
  /** 这条消息附带的图片（本机文件绝对路径） */
  images?: string[];
  /** 之前的对话（不含 system），用于多轮会话 */
  history?: Msg[];
  maxSteps?: number;
  /** 整次运行的超时（毫秒） */
  timeoutMs?: number;
  /** 可暂停的超时（等操作人回答 / 批准时不计时）；给了就用它，不再用 timeoutMs。创建者负责在运行结束后 dispose */
  deadline?: PausableDeadline;
  guard?: Guardrails;
  approve?: Approver;
  /** 让 AI 能向操作人提问（ask_user 工具用） */
  ask?: Asker;
  /** 外部 Agent 的宿主自定义工具（见 DelegateInput.hostTools） */
  hostTools?: Record<string, HostTool>;
  context?: ContextManager;
  emit?: Emit;
  signal?: AbortSignal;
  /** 沙箱根目录 */
  root: string;
  runId?: string;
  /** 外部 Agent 的会话标识：同一个值 = 续接同一个 Agent（见 DelegateInput.sessionKey） */
  sessionKey?: string;
  /** 开全新上下文（不续接旧 Agent） */
  freshSession?: boolean;
  /**
   * 探索预算（工具调用次数上限）。
   * 外部 Agent（Cursor）与本地模型 loop 都会用：到数就收尾写结论，避免只读步骤空转到超时。
   */
  toolBudget?: number;
}

/** 统一入口：按 provider 类型走"自驱 loop"或"委托外部 Agent" */
export async function run(opts: RunOptions): Promise<RunResult> {
  const emit = opts.emit ?? (() => {});
  const runId = opts.runId ?? newRunId();
  emit({ type: "run_start", runId, provider: opts.provider.id, input: opts.input });

  const signal = withTimeout(opts.signal, opts.deadline ? undefined : opts.timeoutMs, opts.deadline);
  const result =
    opts.provider.kind === "model"
      ? await runAgent({ ...opts, model: opts.provider.adapter, emit, signal })
      : await runDelegate({ ...opts, emit, signal, backend: opts.provider.backend });
  return result;
}

const userMsg = (o: { input: string; images?: string[] }): Msg => ({ role: "user", content: o.input, ...(o.images?.length ? { images: o.images } : {}) });

function withTimeout(signal: AbortSignal | undefined, ms: number | undefined, deadline?: PausableDeadline): AbortSignal {
  const sigs: AbortSignal[] = [];
  if (signal) sigs.push(signal);
  if (deadline) sigs.push(deadline.signal);
  else if (ms && ms > 0) sigs.push(AbortSignal.timeout(ms));
  if (!sigs.length) return new AbortController().signal;
  return sigs.length === 1 ? sigs[0] : AbortSignal.any(sigs);
}

/** 核心：模型 → 工具调用 → 结果回填 → 继续，直到结束 */
export async function runAgent(
  opts: Omit<RunOptions, "provider" | "emit" | "signal"> & { model: ModelAdapter; emit: Emit; signal: AbortSignal },
): Promise<RunResult> {
  const { model, emit, signal, root } = opts;
  // 工具输出被截断时留下完整内容，并从这一步起把 read_tool_output 交给模型，让它能取回被截掉的部分
  const store = new ToolOutputStore();
  const tools: Tool[] = [...opts.tools];
  const guard = opts.guard ?? new Guardrails();
  const approve = opts.approve ?? denyAll;
  const context = opts.context ?? new ContextManager({ maxTokens: 48000 }, emit);
  const maxSteps = opts.maxSteps ?? 20;
  /** 0（或负数）= 不限步数：靠超时、中断、探索预算和下面的「重复调用」检测收尾 */
  const unlimited = maxSteps <= 0;
  const budget = opts.toolBudget && opts.toolBudget > 0 ? opts.toolBudget : 0;
  const callCounts = new Map<string, number>();
  let looping: { name: string; n: number } | undefined;
  let budgetHit = false;
  let usedTools = 0;
  const byName = new Map(tools.map(t => [t.name, t]));
  // 动态挂载：模型自己调 load_tools 把本轮没挂上的插件 / MCP 工具挂进来，下一步就能直接调
  const addTools = (list: Tool[]) => {
    for (const t of list) {
      if (byName.has(t.name)) continue;
      tools.push(t);
      byName.set(t.name, t);
    }
  };

  let messages: Msg[] = [
    { role: "system", content: opts.system },
    // 历史里蒙混进来的控制提示（旧版本存进去的「不能再调工具」）一律丢掉，否则模型会以为自己没工具
    ...dropControlHints(opts.history),
    userMsg(opts),
  ];
  let steps = 0;
  let tokens = 0;

  const finish = (reason: RunResult["reason"], text = "", error?: string): RunResult => {
    emit({ type: "done", reason, text, error });
    return { reason, text, steps, tokens, error, messages: dropControlHints(slimMessagesForHistory(messages.slice(1))) };
  };

  for (let step = 1; unlimited || step <= maxSteps; step++) {
    if (signal.aborted) return finish("aborted", "", abortReason(signal));
    steps = step;

    messages = context.fit(messages);
    emit({ type: "model_call", step, messages });

    const t0 = Date.now();
    let reply;
    const prog = coalesceProgress(emit);
    try {
      reply = await model.chat(messages, tools, signal, (line, kind) => {
        if (!signal.aborted) prog.push(line, kind);
      });
    } catch (e: any) {
      prog.flush();
      if (signal.aborted) return finish("aborted", "", abortReason(signal));
      return finish("error", "", `模型调用失败：${e?.message ?? e}`);
    }
    prog.flush();
    const used = reply.usage?.total ?? 0;
    tokens += used;
    // 终局才把思考结论提升进 content；中途要调工具只拆 think 标签
    const toolCalls = reply.toolCalls;
    const terminal = !toolCalls?.length;
    reply = { ...reply, message: materializeAssistantMessage(reply.message, { promote: terminal }) };
    emit({ type: "model_reply", step, reply, ms: Date.now() - t0, tokens: used });

    const assistant: Msg = { ...reply.message, role: "assistant", toolCalls };
    messages.push(assistant);

    if (terminal) return finish("final", displayText(reply.message));

    type Planned =
      | { id: string; kind: "immediate"; output: string }
      | { id: string; kind: "run"; tool: Tool; args: any };
    const planned: Planned[] = [];
    for (const call of toolCalls!) {
      // 问人 / 登记下一步不计入探索预算、也不受预算封顶：它们不是「探索」，预算用完也得能停下来问、能交接
      const free = BUDGET_FREE_TOOLS.has(call.name);
      if (budget && usedTools >= budget && !free) {
        budgetHit = true;
        planned.push({ id: call.id, kind: "immediate", output: "探索预算已用完，本工具未执行。请直接基于已有信息写结论 / 产物。" });
        continue;
      }
      if (!free) usedTools++;
      // 同一个工具、同样的参数反复调：多半是卡在循环里（不限步数时尤其要防着，不然要空转到超时）
      let key = call.name;
      try {
        key += JSON.stringify(call.args ?? null);
      } catch {
        /* 参数没法序列化就只按名字算 */
      }
      const n = (callCounts.get(key) ?? 0) + 1;
      callCounts.set(key, n);
      if (n >= REPEAT_LIMIT && !looping) looping = { name: call.name, n };
      const tool = byName.get(call.name);
      if (!tool) {
        planned.push({ id: call.id, kind: "immediate", output: `错误：未知工具 ${call.name}，可用工具：${[...byName.keys()].join(", ")}` });
        continue;
      }
      const parsed = tool.schema.safeParse(call.args);
      if (!parsed.success) {
        planned.push({ id: call.id, kind: "immediate", output: `参数错误：${parsed.error.message}` }); // 回填给模型，让它自我纠正
        continue;
      }
      let verdict = guard.check(tool, parsed.data);
      if (verdict.action === "ask") {
        const ok = await approve({ tool, args: parsed.data, reason: verdict.reason }).catch(() => false);
        emit({ type: "approval", step, name: tool.name, args: parsed.data, approved: ok });
        verdict = ok ? { action: "allow" } : { action: "deny", reason: "审批未通过" };
      }
      if (verdict.action === "deny") {
        emit({ type: "tool_blocked", step, name: tool.name, reason: verdict.reason });
        planned.push({ id: call.id, kind: "immediate", output: `被护栏拒绝：${verdict.reason}` });
        continue;
      }
      emit({ type: "tool_call", step, name: tool.name, args: parsed.data, id: call.id });
      planned.push({ id: call.id, kind: "run", tool, args: parsed.data });
    }

    // 同一次回复里的多个「只读」工具并行执行（Flowship / pi-agent-core 的默认做法）：
    // 模型一次发 2~3 个 read / search / fetch 时不再一个个等；写 / 执行 / 提问仍然串行。
    const runnable = planned.filter((p): p is Extract<Planned, { kind: "run" }> => p.kind === "run");
    const canParallel = runnable.length > 1 && runnable.every(p => p.tool.risk === "read" && p.tool.name !== "ask_user");
    const outputs = new Map<string, string>();
    const elapsed = new Map<string, number>();
    if (canParallel) {
      const t0 = Date.now();
      const results = await Promise.all(runnable.map(p => p.tool.run(p.args, { signal, root, ask: opts.ask, addTools }).catch(e => `工具异常：${e?.message ?? e}`)));
      runnable.forEach((p, i) => {
        outputs.set(p.id, results[i]!);
        elapsed.set(p.id, Date.now() - t0);
      });
    } else {
      for (const p of runnable) {
        const t1 = Date.now();
        outputs.set(p.id, await p.tool.run(p.args, { signal, root, ask: opts.ask, addTools }).catch(e => `工具异常：${e?.message ?? e}`));
        elapsed.set(p.id, Date.now() - t1);
      }
    }

    for (const p of planned) {
      let output: string;
      if (p.kind === "immediate") {
        output = p.output;
      } else {
        output = outputs.get(p.id) ?? "";
        if (p.tool.name !== "read_tool_output") output = store.cap(p.id, output, context.maxToolOutput);
        if (store.used && !byName.has("read_tool_output")) {
          const t = store.tool();
          tools.push(t);
          byName.set(t.name, t);
        }
        emit({ type: "tool_result", step, name: p.tool.name, output, ms: elapsed.get(p.id) ?? 0, id: p.id });
      }
      messages.push({ role: "tool", toolCallId: p.id, content: output.length > context.maxToolOutput + 400 ? truncate(output, context.maxToolOutput) : output });
      if (budget && usedTools >= budget) budgetHit = true;
    }
    if (budgetHit) {
      emit({ type: "agent_progress", line: `已调用 ${usedTools} 次工具，到本步的探索上限，让它直接写结论…`, kind: "status" });
      break;
    }
    if (looping) break;
  }
  // 步数 / 预算用完，或卡在重复调用：再让模型（不算一步、不许再调工具）把结论说清楚
  let summary = "";
  if (!signal.aborted) {
    const hintText = looping
      ? WRAP_UP.replace("步数已用完", "你在重复同样的调用")
      : budgetHit
        ? BUDGET_WRAP_UP
        : WRAP_UP;
    const hint: Msg = { role: "user", content: hintText };
    messages.push(hint);
    try {
      messages = context.fit(messages);
      emit({ type: "model_call", step: steps + 1, messages });
      const t0 = Date.now();
      const prog = coalesceProgress(emit);
      let reply;
      try {
        // 收尾不许再调工具，避免「总结」又变成下一轮探索
        reply = await model.chat(messages, [], signal, (line, kind) => {
          if (!signal.aborted) prog.push(line, kind);
        });
      } finally {
        prog.flush();
      }
      const used = reply.usage?.total ?? 0;
      tokens += used;
      const finalized = {
        ...reply,
        message: materializeAssistantMessage(reply.message, { promote: !reply.toolCalls?.length }),
      };
      emit({ type: "model_reply", step: steps + 1, reply: finalized, ms: Date.now() - t0, tokens: used });
      if (!finalized.toolCalls?.length) {
        summary = displayText(finalized.message);
        if (summary || finalized.message.reasoning?.trim()) messages.push({ ...finalized.message, role: "assistant" });
      }
    } catch {
      /* 总结不出来就算了，照旧按步数用完处理 */
    }
    // 收尾提示只用于这一轮，不进历史（finish 还会统一滤一遍）：不然存进会话后，后面每轮模型都以为自己没工具
  }
  // 探索预算到了且写出了结论：按正常完成交给 UI（产物能进左侧），别显示成「出错」
  if (budgetHit && summary) return finish("final", summary);
  return finish(
    "max_steps",
    summary,
    looping
      ? `同一个调用（${looping.name}，参数相同）已重复 ${looping.n} 次，像是卡在循环里，已停止`
      : budgetHit
        ? `已调用 ${usedTools} 次工具，到探索上限`
        : `超过最大步数 ${maxSteps}`,
  );
}

/** 不计入探索预算、且预算用完仍可调用的工具：问人（ask_user）与登记自动推进（advance_next） */
const BUDGET_FREE_TOOLS = new Set(["ask_user", "advance_next"]);
/** 同一个工具 + 同样参数累计调这么多次，就当卡在循环里 */
const REPEAT_LIMIT = 15;
const WRAP_UP = "【步数已用完】这次不能再调用任何工具了。请直接用文字回复（简明扼要，别贴大段代码 / 原文）：1) 已经完成了什么、查到了什么（给出具体结论 / 文件 / 数据）；2) 还有什么没做完、卡在哪；3) 建议下一步怎么做。用户回复「继续」你就接着做。";
const BUDGET_WRAP_UP =
  "【探索预算已用完】这次不能再调用任何工具了。请基于已经查到的信息直接写出完整结论 / 产物（简明扼要，别贴大段代码 / 原文，一般不超过 400 字）；缺的信息写进「待确认」，不要再说还要再查。";

/** 委托给自带 loop 的外部 Agent。工具由外部 Agent 自己管，harness 提供观测、超时与中断 */
export async function runDelegate(
  opts: Omit<RunOptions, "provider" | "emit" | "signal"> & {
    backend: import("./types").AgentBackend;
    emit: Emit;
    signal: AbortSignal;
  },
): Promise<RunResult> {
  const { backend, emit, signal } = opts;
  const recent = (opts.history ?? [])
    .filter(m => (m.role === "user" || m.role === "assistant") && m.content)
    .slice(-6)
    .map(m => `${m.role === "user" ? "用户" : "助手"}：${truncate(m.content, 1500)}`)
    .join("\n");
  // 换模型 / 换 Agent（如切到 Cursor）会新开会话：把上一轮用过的工具、动过的文件 / 命令也带上，不让它从零再摸一遍。
  // 只取调用记录（不拿工具输出），长度可控。
  const clue = (() => {
    const tools = new Map<string, number>();
    const spots = new Set<string>();
    for (const m of opts.history ?? []) {
      for (const c of m.toolCalls ?? []) {
        tools.set(c.name, (tools.get(c.name) ?? 0) + 1);
        const a = c.args as Record<string, unknown> | undefined;
        const p = a?.["path"] ?? a?.["file_path"] ?? a?.["filePath"] ?? a?.["file"];
        if (typeof p === "string" && p.trim() && spots.size < 40) spots.add(p.trim());
        const cmd = a?.["command"] ?? a?.["cmd"];
        if (typeof cmd === "string" && cmd.trim() && spots.size < 40) spots.add(`$ ${cmd.trim().slice(0, 140)}`);
      }
    }
    if (!tools.size) return "";
    const top = [...tools.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 12)
      .map(([n, k]) => `${n}×${k}`)
      .join("、");
    return [
      `【上一轮做过的操作】${top}`,
      spots.size ? `【上一轮动过的位置（需要时复核这些，不要重复全量搜索）】\n${[...spots].map(s => `- ${s}`).join("\n")}` : "",
    ]
      .filter(Boolean)
      .join("\n");
  })();
  const prompt = [
    opts.system && `【系统要求】${opts.system}`,
    recent && `【此前对话】\n${recent}`,
    clue && `【上一轮的线索】\n${clue}`,
    `【当前任务】\n${opts.input}`,
    opts.images?.length && `【附带图片（本机文件，可直接查看）】\n${opts.images.join("\n")}`,
  ]
    .filter(Boolean)
    .join("\n\n");
  const base: Msg[] = [...(opts.history ?? []), userMsg(opts)];
  // 中断要立刻生效：外部 Agent 在「准备中」（创建会话、提交任务）阶段往往不响应 signal，
  // 所以这里不能干等 backend.run 自己返回，而是让「中断」和「运行结束」赛跑。
  // backend 自己仍会收到 signal 去清理（杀进程 / 取消 run），只是用户界面不必等它。
  let onAbort: (() => void) | undefined;
  const aborted$ = new Promise<never>((_, reject) => {
    const fail = () => reject(new Error(abortReason(signal)));
    if (signal.aborted) return fail();
    onAbort = fail;
    signal.addEventListener("abort", fail, { once: true });
  });
  const prog = coalesceProgress(emit);
  try {
    // 续接旧 Agent 时它已经有系统要求和此前的对话，只发这一轮的任务
    const resumePrompt = [`【当前任务】\n${opts.input}`, opts.images?.length && `【附带图片（本机文件，可直接查看）】\n${opts.images.join("\n")}`, AGENT_EFFICIENCY, AGENT_GUARDS].filter(Boolean).join("\n\n");
    const running = backend.run({
      prompt,
      ...(opts.sessionKey ? { sessionKey: opts.sessionKey, resumePrompt, ...(opts.freshSession ? { freshSession: true } : {}) } : {}),
      ...(opts.toolBudget ? { toolBudget: opts.toolBudget } : {}),
      ...(opts.ask ? { ask: opts.ask } : {}),
      ...(opts.hostTools ? { hostTools: opts.hostTools } : {}),
      images: opts.images,
      cwd: opts.root,
      signal,
      onProgress: (line, kind) => {
        if (!signal.aborted) prog.push(line, kind);
      },
    });
    running.catch(() => {}); // 赛跑输了之后它再失败也不算未处理异常
    const r = await Promise.race([running, aborted$]);
    prog.flush();
    emit({ type: "done", reason: "final", text: r.text });
    return {
      reason: "final",
      text: r.text,
      steps: 1,
      tokens: r.usage?.total ?? 0,
      messages: [...base, { role: "assistant", content: r.text }],
    };
  } catch (e: any) {
    prog.flush();
    const aborted = signal.aborted;
    const error = aborted ? abortReason(signal) : `外部 Agent 失败：${e?.message ?? e}`;
    emit({ type: "done", reason: aborted ? "aborted" : "error", error });
    return { reason: aborted ? "aborted" : "error", text: "", steps: 1, tokens: 0, messages: base, error };
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}

function abortReason(signal: AbortSignal): string {
  const r: any = signal.reason;
  return r?.name === "TimeoutError" ? "运行超时" : "已中断";
}
