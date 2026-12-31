import { ContextManager, dropControlHints, slimMessagesForHistory, truncate } from "./context";
import { Guardrails, denyAll, type Approver } from "./guardrails";
import type { Asker, Emit, HarnessEvent, HostTool, ModelAdapter, Msg, Provider, ResolvedProviderCaps, RunResult, Tool } from "./types";
import { newRunId } from "./trace";
import { ToolOutputStore } from "../tools/tool-output";
import type { PausableDeadline } from "./deadline";
import { AGENT_EFFICIENCY, AGENT_GUARDS } from "../prompt/agent-safety";
import { coalesceProgress } from "./progress";
import { MAX_RETRIES, causeMessageOf, isRetryableRunError, retriesUsedOf, withRetry } from "./retry";
import { displayText, materializeAssistantMessage } from "../models/reply-text";
import { collapseRepeatedReply } from "../models/stream-merge";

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
  /** 只思考没有进展的空转上限（毫秒）：思考在持续吐字时「没输出」检测不会触发，能烧到整轮超时；超过就自动停。0 = 不启用；不给用默认 10 分钟 */
  stallMs?: number;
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
  /** 额外可写根（任务多仓隔离工作区）：透传给工具 ctx，主根之外的仓也能读写 */
  extraRoots?: string[];
  runId?: string;
  /** 供给方能力声明（归一后的）：委托路径按它决定转发哪些参数（图片内联/续接等），不给则按 kind 默认 */
  caps?: ResolvedProviderCaps;
  /** 外部 Agent 的会话标识：同一个值 = 续接同一个 Agent（见 DelegateInput.sessionKey） */
  sessionKey?: string;
  /** 开全新上下文（不续接旧 Agent） */
  freshSession?: boolean;
  /** 自动重试的退避间隔（毫秒）：不给用默认 [2s, 4s, 8s]，最多重试 3 次；测试可传 [0, 0, 0] */
  retryDelaysMs?: number[];
}

/** 只思考、没有工具/正文产出的空转默认上限：10 分钟。正常回复给工具的思考远短于此；长命令执行中豁免（见 run） */
export const THINK_STALL_MS = 600_000;

/** 这条事件算「有进展」吗：工具调用/结果、回复正文、非思考的过程行都算；纯思考增量不算 */
function isProgressEvent(e: HarnessEvent): boolean {
  switch (e.type) {
    case "tool_call":
    case "tool_result":
    case "tool_blocked":
    case "approval":
      return true;
    case "model_reply":
      return !!e.reply.toolCalls?.length || !!e.reply.message.content?.trim();
    case "agent_progress":
      return e.kind !== "thinking";
    default:
      return false;
  }
}

/** 统一入口：按 provider 类型走"自驱 loop"或"委托外部 Agent" */
export async function run(opts: RunOptions): Promise<RunResult> {
  const rawEmit = opts.emit ?? (() => {});
  const runId = opts.runId ?? newRunId();
  // 「只思考」看门狗：推理模型可能在一轮回复里只吐思考、迟迟不给工具/正文，
  // 事件流一直有动静，普通「没输出」检测永远不会触发，能空转烧满整轮超时（默认 60 分钟）。
  // 还没动过手时，只有工具/正文才续命；已经调用过工具或写出正文之后，后续思考是在分析结果，也算进展。
  // 工具正在执行（已发 tool_call 未回结果）和等用户提问/批准（deadline 暂停）时豁免。
  const stallMs = opts.stallMs ?? THINK_STALL_MS;
  const stallCtrl = new AbortController();
  let lastProgress = Date.now();
  let pendingTools = 0;
  let sawOutput = false;
  const emit: Emit = e => {
    if (e.type === "tool_call") pendingTools++;
    else if (e.type === "tool_result") pendingTools = Math.max(0, pendingTools - 1);
    const thinkingAfterWork = sawOutput && e.type === "agent_progress" && e.kind === "thinking";
    if (isProgressEvent(e) || thinkingAfterWork) lastProgress = Date.now();
    if (isProgressEvent(e)) sawOutput = true;
    rawEmit(e);
  };
  emit({ type: "run_start", runId, provider: opts.provider.id, input: opts.input });

  const signal = AbortSignal.any([withTimeout(opts.signal, opts.deadline ? undefined : opts.timeoutMs, opts.deadline), stallCtrl.signal]);
  let timer: ReturnType<typeof setInterval> | undefined;
  if (stallMs > 0) {
    const tick = Math.min(1000, Math.max(50, Math.floor(stallMs / 4) || 50));
    timer = setInterval(() => {
      if (signal.aborted) return;
      if (opts.deadline?.paused || pendingTools > 0) {
        lastProgress = Date.now();
        return;
      }
      if (Date.now() - lastProgress >= stallMs) {
        const err = new Error("长时间只有思考没有进展");
        err.name = "StallError";
        stallCtrl.abort(err);
      }
    }, tick);
    // 不用 unref：停滞看门狗是防挂死的兜底，定时器在 finally 里统一清理
  }
  try {
    return opts.provider.kind === "model"
      ? await runAgent({ ...opts, model: opts.provider.adapter, emit, signal })
      : await runDelegate({ ...opts, emit, signal, backend: opts.provider.backend });
  } finally {
    if (timer) clearInterval(timer);
  }
}

const userMsg = (o: { input: string; images?: string[] }): Msg => ({ role: "user", content: o.input, ...(o.images?.length ? { images: o.images } : {}) });

/** 一轮内后续步不再重发图片：首步已给模型看过，之后每步整段重发纯烧 token（无缓存的通道尤其贵）。
 *  只改发给模型的视图（留路径提示），历史本身不变，下一轮首步还能带上图 */
function stripStepImages(msgs: Msg[]): Msg[] {
  if (!msgs.some(m => m.images?.length)) return msgs;
  return msgs.map(m => {
    if (!m.images?.length) return m;
    const { images: _drop, ...rest } = m;
    const note = `（附带图片已在首步提供，路径：${m.images!.join("、")}）`;
    return { ...rest, content: m.content ? `${m.content}\n${note}` : note };
  });
}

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
  const { model, emit, signal, root, extraRoots } = opts;
  // 工具输出被截断时留下完整内容，并从这一步起把 read_tool_output 交给模型，让它能取回被截掉的部分
  const store = new ToolOutputStore();
  const tools: Tool[] = [...opts.tools];
  const guard = opts.guard ?? new Guardrails();
  const approve = opts.approve ?? denyAll;
  const context = opts.context ?? new ContextManager({ maxTokens: 48000 }, emit);
  const maxSteps = opts.maxSteps ?? 20;
  /** 0（或负数）= 不限步数：靠超时、中断和下面的「重复调用」检测收尾 */
  const unlimited = maxSteps <= 0;
  /** 不限步数时的兜底硬顶：正常任务到不了，防失控循环烧满额度（整轮超时是分钟级）；到顶走收尾总结，用户说「继续」可接着做 */
  const STEP_SAFETY_CAP = 300;
  const stepCap = unlimited ? STEP_SAFETY_CAP : maxSteps;
  /** 同一轮里相同参数的只读调用直接复用上次结果：重复读同一文件全文是最常见的 token 浪费；任一写操作执行后整体失效 */
  const readCache = new Map<string, { step: number; head: string }>();
  const callCounts = new Map<string, number>();
  let looping: { name: string; n: number } | undefined;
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
  let ranAnyTool = false;

  const finish = (reason: RunResult["reason"], text = "", error?: string, retries?: number): RunResult => {
    emit({ type: "done", reason, text, error, ...(retries ? { retries } : {}) });
    return { reason, text, steps, tokens, error, ...(retries ? { retries } : {}), messages: dropControlHints(slimMessagesForHistory(messages.slice(1))) };
  };

  for (let step = 1; step <= stepCap; step++) {
    if (signal.aborted) return finish("aborted", "", abortReason(signal));
    steps = step;

    messages = context.fit(messages);
    // 第 2 步起不再重发图片：首步已给模型看过，之后每步整段重发纯烧 token（无缓存的通道尤其贵）；历史仍保留路径
    const wire = step > 1 ? stripStepImages(messages) : messages;
    emit({ type: "model_call", step, messages: wire });

    const t0 = Date.now();
    let reply;
    const prog = coalesceProgress(emit);
    try {
      // 同一步的模型调用失败（连接/服务端临时问题）：原地自动重试（最多 3 次）；
      // 这一步还没执行任何工具，重试用同一份 messages，不会重复做事
      const r = await withRetry(
        () =>
          model.chat(wire, tools, signal, (line, kind) => {
            if (!signal.aborted) prog.push(line, kind);
          }),
        {
          signal,
          delaysMs: opts.retryDelaysMs,
          onRetry: n => prog.push(`模型调用失败，正在自动重试（第 ${n}/${MAX_RETRIES} 次）…`, "status"),
        },
      );
      reply = r.value;
    } catch (e: any) {
      prog.flush();
      if (signal.aborted) return finish("aborted", "", abortReason(signal));
      const used = retriesUsedOf(e);
      return finish(
        "error",
        "",
        used >= MAX_RETRIES ? `模型调用失败（已自动重试 ${used} 次仍失败）：${causeMessageOf(e)}` : `模型调用失败：${causeMessageOf(e)}`,
        used || undefined,
      );
    }
    prog.flush();
    const used = reply.usage?.total ?? 0;
    tokens += used;
    // 终局才把思考结论提升进 content；中途要调工具只拆 think 标签
    const toolCalls = reply.toolCalls;
    if (toolCalls?.length) ranAnyTool = true;
    const terminal = !toolCalls?.length;
    reply = { ...reply, message: materializeAssistantMessage(reply.message, { promote: terminal }) };
    emit({ type: "model_reply", step, reply, ms: Date.now() - t0, tokens: used });

    const assistant: Msg = { ...reply.message, role: "assistant", toolCalls };
    messages.push(assistant);

    if (terminal) {
      const text = displayText(reply.message);
      // 空回复判错（借鉴 Flowship 的结算口径）：没调过任何工具、也没写出一句话就「完成」，多半是接口地址填错 / 网关吞了正文 / 模型拒答，报明确错误不要假成功
      if (!text.trim() && !ranAnyTool) return finish("error", "", "模型返回了空回复（没有正文也没有工具调用），可能是接口地址填错或网关吞了回复，请检查配置后重试");
      return finish("final", text);
    }

    type Planned =
      | { id: string; kind: "immediate"; output: string }
      | { id: string; kind: "run"; tool: Tool; args: any; key: string };
    const planned: Planned[] = [];
    // 只读去重：已执行过的相同调用直接复用结果（precomputed 里），同一批里重复出现的第二次也不再执行
    const precomputed = new Map<string, string>();
    const batchReads = new Set<string>();
    let mutatedInBatch = false;
    for (const call of toolCalls!) {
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
      // 只读重复调用去重：本轮已读过相同参数、且这一批里前面没有写操作时，不重复执行（只回开头，全文上文已有）
      const dedupable = tool.risk === "read" && tool.name !== "ask_user" && tool.name !== "read_tool_output";
      if (dedupable && !mutatedInBatch) {
        const hit = readCache.get(key);
        if (hit) precomputed.set(call.id, `（第 ${hit.step} 步已按相同参数读取过，为节省上下文不重复贴全文；开头部分：\n${hit.head}\n……全文见上文那次结果，需要的话可用 read_tool_output 取回被截断的部分）`);
        else if (batchReads.has(key)) precomputed.set(call.id, "（同一次回复里已按相同参数读取过，见本批上一条同名调用的结果）");
        else batchReads.add(key);
      }
      if (tool.risk !== "read") mutatedInBatch = true;
      emit({ type: "tool_call", step, name: tool.name, args: parsed.data, id: call.id });
      planned.push({ id: call.id, kind: "run", tool, args: parsed.data, key });
    }

    // 同一次回复里的多个「只读」工具并行执行（Flowship / pi-agent-core 的默认做法）：
    // 模型一次发 2~3 个 read / search / fetch 时不再一个个等；写 / 执行 / 提问仍然串行。
    const runnable = planned.filter((p): p is Extract<Planned, { kind: "run" }> => p.kind === "run");
    const canParallel = runnable.length > 1 && runnable.every(p => p.tool.risk === "read" && p.tool.name !== "ask_user");
    const outputs = new Map<string, string>();
    const elapsed = new Map<string, number>();
    if (canParallel) {
      const t0 = Date.now();
      const results = await Promise.all(runnable.map(p => precomputed.get(p.id) ?? p.tool.run(p.args, { signal, root, extraRoots, ask: opts.ask, addTools }).catch(e => `工具异常：${e?.message ?? e}`)));
      runnable.forEach((p, i) => {
        outputs.set(p.id, results[i]!);
        elapsed.set(p.id, precomputed.has(p.id) ? 0 : Date.now() - t0);
        const out = results[i]!;
        if (!precomputed.has(p.id) && out.length > DEDUP_MIN_CHARS) readCache.set(p.key, { step, head: out.slice(0, 200) });
      });
    } else {
      for (const p of runnable) {
        if (precomputed.has(p.id)) {
          outputs.set(p.id, precomputed.get(p.id)!);
          elapsed.set(p.id, 0);
          continue;
        }
        const t1 = Date.now();
        const out = await p.tool.run(p.args, { signal, root, extraRoots, ask: opts.ask, addTools }).catch(e => `工具异常：${e?.message ?? e}`);
        outputs.set(p.id, out);
        elapsed.set(p.id, Date.now() - t1);
        if (p.tool.risk !== "read") readCache.clear(); // 写操作后先前的读取结果作废
        else if (out.length > DEDUP_MIN_CHARS) readCache.set(p.key, { step, head: out.slice(0, 200) });
      }
    }

    for (const p of planned) {
      let output: string;
      if (p.kind === "immediate") {
        output = p.output;
      } else {
        output = outputs.get(p.id) ?? "";
        // ask_user 的结果是操作人的输入（问题+回答），不是给模型摘要的工具输出：
        // 截中间会把 JSON 截碎、回答丢条（记录卡少显示），模型那边也会拿到残缺的自定义回答。
        // 它构造上有界（问题≤500 字、自定义文本桌面端≤2000 字/条），故豁免截断，同 read_tool_output 口径
        if (p.tool.name !== "read_tool_output" && p.tool.name !== "ask_user") output = store.cap(p.id, output, context.maxToolOutput);
        if (store.used && !byName.has("read_tool_output")) {
          const t = store.tool();
          tools.push(t);
          byName.set(t.name, t);
        }
        emit({ type: "tool_result", step, name: p.tool.name, output, ms: elapsed.get(p.id) ?? 0, id: p.id });
      }
        messages.push({ role: "tool", toolCallId: p.id, content: (p.kind !== "immediate" && p.tool.name === "ask_user") || output.length <= context.maxToolOutput + 400 ? output : truncate(output, context.maxToolOutput) });
    }
    // 步数软预算：到阈值提醒模型收尾（不硬切断；重复调用检测、步数上限与超时仍在）。提示以「步数提醒」开头，结束时会被滤出历史
    const budgetHint = BUDGET_HINTS.find(h => h.at === step);
    if (budgetHint && !looping) {
      messages.push({ role: "user", content: budgetHint.text });
      emit({ type: "agent_progress", line: `本轮已连续执行 ${step} 步，已提示模型收尾`, kind: "status" });
    }
    if (looping) break;
  }
  // 步数用完，或卡在重复调用：再让模型（不算一步、不许再调工具）用几句话收尾
  let summary = "";
  if (!signal.aborted) {
    const hintText = looping
      ? "【你在重复同样的调用，先停一下】不要再调用任何工具，直接用几句话说明：已完成什么 / 卡在哪一步 / 下一步怎么做；不要贴大段代码或复盘过程。用户回复「继续」你再接着做。"
      : WRAP_UP;
    const hint: Msg = { role: "user", content: hintText };
    messages.push(hint);
    try {
      messages = context.fit(messages);
      const wireMsgs = stripStepImages(messages);
      emit({ type: "model_call", step: steps + 1, messages: wireMsgs });
      const t0 = Date.now();
      const prog = coalesceProgress(emit);
      let reply;
      try {
        // 收尾不许再调工具，避免「总结」又变成下一轮探索
        reply = await model.chat(wireMsgs, [], signal, (line, kind) => {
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
  return finish(
    "max_steps",
    summary,
    looping
      ? `同一个调用（${looping.name}，参数相同）已重复 ${looping.n} 次，像是卡在循环里，已停止`
      : unlimited
        ? `本轮已连续执行 ${steps} 步，已自动收尾（点「继续」可接着做）`
        : `超过最大步数 ${maxSteps}`,
  );
}

/** 同一个工具 + 同样参数累计调这么多次，就当卡在循环里 */
const REPEAT_LIMIT = 15;

/** 只读结果超过这么多字符才值得缓存去重（太短的复用收益抵不过提示本身） */
const DEDUP_MIN_CHARS = 200;

/** 步数软预算：到点提醒模型收尾而不是硬切断，越往后措辞越强；250 步后系统兜底硬顶收尾 */
const BUDGET_HINTS: Array<{ at: number; text: string }> = [
  {
    at: 30,
    text: "【步数提醒】这一轮已连续执行约 30 步。后续优先把已确认的部分收尾，不要再开启全新方向的探索或全仓搜索；确实还差关键一步的可以做完再收口；剩余工作不是几步能完的，先回复说明进度与下一步，用户说「继续」你再接着做。",
  },
  {
    at: 60,
    text: "【步数提醒】这一轮已连续执行约 60 步，消耗很高。请停止开启新的探索：只做完当前正在做的这一步，然后直接回复收尾（做了什么 / 还差什么）；不要再调用新的搜索、读取或命令来扩大范围。",
  },
  {
    at: 100,
    text: "【步数提醒】这一轮已连续执行约 100 步。请在完成当前这一个小步后立刻收尾回复，不要再调用任何新工具去查新的东西；没做完的在回复里写清还差哪一步即可。",
  },
  {
    at: 150,
    text: "【步数提醒】这一轮已连续执行约 150 步，额度消耗严重。请立即收尾：不要再调用任何工具，直接用几句话说明已完成什么、还差什么。",
  },
  {
    at: 200,
    text: "【步数提醒】这一轮已连续执行约 200 步。请立即收尾，不要再调用任何工具；用几句话说明进度，下一步等用户说「继续」。",
  },
  {
    at: 250,
    text: "【步数提醒】这一轮已连续执行约 250 步，系统即将自动收尾。请立即停止调用工具并直接回复总结。",
  },
];
const WRAP_UP = "【这一轮先停在这里】不要再调用任何工具，直接用几句话说明：已完成什么 / 结果是什么，没做完的写还差哪一步（没有就不写）；不要贴大段代码或复盘过程。用户回复「继续」你再接着做。";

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
  const prog = coalesceProgress(emit);
  // 续接旧 Agent 时它已经有系统要求和此前的对话，只发这一轮的任务；但系统要求里点名 ask_user 的指引不会再发，
  // 只剩效率提示里的泛称「提问工具」，它就会退化成在回复末尾列「选项 A / B」等用户打字——有提问通道时每轮末尾点名带一遍
  const askResume = opts.ask ? "【需要你拍板时】先用 ask_user 工具弹选项卡让用户点击作答（关键改动、多方案取舍、缺关键信息），不要只在回复末尾列「选项 A / B」等用户打字；用户已明确交代的事不要再用它问一遍。" : undefined;
  const resumePrompt = [`【当前任务】\n${opts.input}`, opts.images?.length && `【附带图片（本机文件，可直接查看）】\n${opts.images.join("\n")}`, AGENT_EFFICIENCY, AGENT_GUARDS, askResume].filter(Boolean).join("\n\n");
  // 重试时捎带一句「接着做」：能续接会话的后端靠它接回上下文（不再整单重发），不能续接的至少知道先看工作区现状
  const retryNote = "（系统消息：刚才这次运行失败，系统正在自动重试。请从中断的地方继续——已经完成的不用重做、已经说过的不用重复，接着往下做完。）";
  // 这次运行是否已经产出实质过程（思考/正文/工具）：决定失败后能不能安全地自动重跑整单
  let sawWork = false;
  // 工具行 / 正文行是否出现：判「空回复」用（只想了不算产出，与 Flowship 的 sawOutput 口径一致）
  let sawToolProgress = false;
  let sawTextProgress = false;
  const attemptOnce = async (attempt: number) => {
    // 中断要立刻生效：外部 Agent 在「准备中」（创建会话、提交任务）阶段往往不响应 signal，
    // 所以这里不能干等 backend.run 自己返回，而是让「中断」和「运行结束」赛跑（每次尝试各挂一回）。
    // backend 自己仍会收到 signal 去清理（杀进程 / 取消 run），只是用户界面不必等它。
    let onAbort: (() => void) | undefined;
    const aborted$ = new Promise<never>((_, reject) => {
      const fail = () => reject(new Error(abortReason(signal)));
      if (signal.aborted) return fail();
      onAbort = fail;
      signal.addEventListener("abort", fail, { once: true });
    });
    try {
      const running = backend.run({
        prompt: attempt === 0 ? prompt : `${prompt}\n\n${retryNote}`,
        ...(opts.sessionKey
          ? {
              sessionKey: opts.sessionKey,
              resumePrompt: attempt === 0 ? resumePrompt : [`【当前任务】\n${opts.input}`, opts.images?.length && `【附带图片（本机文件，可直接查看）】\n${opts.images.join("\n")}`, retryNote, askResume].filter(Boolean).join("\n\n"),
              ...(opts.freshSession && attempt === 0 ? { freshSession: true } : {}),
            }
          : {}),
        ...(opts.ask ? { ask: opts.ask } : {}),
        ...(opts.hostTools ? { hostTools: opts.hostTools } : {}),
        // 图片内联按声明转发：不支持的后端只在 prompt 里列路径（上面 prompt 已包含），别把图片当内联参数塞给它
        images: opts.caps && !opts.caps.imagesInline ? undefined : opts.images,
        cwd: opts.root,
        signal,
        onProgress: (line, kind) => {
          if (kind === "text" || kind === "thinking" || kind === "tool") sawWork = true;
          if (kind === "tool") sawToolProgress = true;
          if (kind === "text" && line.trim()) sawTextProgress = true;
          if (!signal.aborted) prog.push(line, kind);
        },
      });
      running.catch(() => {}); // 赛跑输了之后它再失败也不算未处理异常
      const r = await Promise.race([running, aborted$]);
      prog.flush();
      // 空回复判错（借鉴 Flowship）：没调工具、界面上也没出现过正文就结束，多半是接口返回空回复 / 网关吞了正文，报明确错误不要当完成收尾。
      // 报错文案不含可重试关键词，不会被 withRetry 再绕一轮（是否重试由 shouldRetry 按 sawWork/续接能力决定，这里事实性为空、再跑一遍多半还是空）
      if (!String(r.text ?? "").trim() && !sawToolProgress && !sawTextProgress) {
        throw new Error("外部 Agent 没有返回任何内容（接口可能返回了空回复或网关吞了正文），请稍后点「继续」重试或换个模型");
      }
      return r;
    } finally {
      if (onAbort) signal.removeEventListener("abort", onAbort);
    }
  };
  try {
    // 自动重试（最多 3 次）：后端自己会重连的（如 Cursor SDK）不再叠一层；
    // 已经产出实质过程、后端又不能续接旧会话时不盲目重跑整单（可能重复已做完的事），直接失败走手动「继续」
    const r = await withRetry(attemptOnce, {
      signal,
      delaysMs: opts.retryDelaysMs,
      shouldRetry: err => {
        if (backend.selfRetrying) return false;
        if (!isRetryableRunError(err)) return false;
        if (sawWork && !opts.caps?.resume) return false;
        return true;
      },
      onRetry: n => prog.push(`外部 Agent 调用失败，正在自动重试（第 ${n}/${MAX_RETRIES} 次）…`, "status"),
    });
    const finalText = collapseRepeatedReply(r.value.text);
    emit({ type: "done", reason: "final", text: finalText, ...(r.retries ? { retries: r.retries } : {}) });
    return {
      reason: "final",
      text: finalText,
      steps: 1,
      tokens: r.value.usage?.total ?? 0,
      ...(r.retries ? { retries: r.retries } : {}),
      messages: [...base, { role: "assistant", content: finalText }],
    };
  } catch (e: any) {
    prog.flush();
    const aborted = signal.aborted;
    const used = retriesUsedOf(e);
    const error = aborted
      ? abortReason(signal)
      : used >= MAX_RETRIES
        ? `外部 Agent 失败（已自动重试 ${used} 次仍失败）：${causeMessageOf(e)}`
        : `外部 Agent 失败：${causeMessageOf(e)}`;
    emit({ type: "done", reason: aborted ? "aborted" : "error", error, ...(used ? { retries: used } : {}) });
    return { reason: aborted ? "aborted" : "error", text: "", steps: 1, tokens: 0, messages: base, error, ...(used ? { retries: used } : {}) };
  }
}

function abortReason(signal: AbortSignal): string {
  const r: any = signal.reason;
  if (r?.name === "StallError") return "长时间只有思考、没有工具调用或产出，已自动停下避免继续消耗额度（点「继续」带进度接着做）";
  return r?.name === "TimeoutError" ? "运行超时" : "已中断";
}
