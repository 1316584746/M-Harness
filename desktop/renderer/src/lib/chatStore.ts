import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AppState, AskRequest, FileChangeDTO, HarnessEvent, Msg } from "../../../shared/api";
import { api } from "../api";
import { isStatusCheck, skipPluginsFor } from "./budget";
import { type PasteRef, pasteBlock } from "./pasteText";
import { applyQueuedEdit, isQueuePaused, shouldAutoSendQueued, type QueueSettle } from "./queueEdit";
import { groupCatchUp } from "./groupCatchUp";
import { historyAfterRun } from "../../../../src/core/context";
import { continuePrompt, lastRunFromTurns, parseContinue } from "../../../../src/prompt/continue";
import { slim, slimEvents } from "./sessionSlim";
import { applyDefaultProvider } from "./sessionDefault";

/** 运行中按回车排队的消息 */
export interface QueuedMsg {
  text: string;
  onFinished?: () => void;
  runInput?: string;
  images?: string[];
  /** 粘贴的大段文本（已收成 .txt 文件） */
  pastes?: PasteRef[];
  /** 这条是「推进任务」里选的哪一步（任务页按步骤分开存产物用） */
  step?: StepRef;
  /** 右侧自由追问绑到产物：更新左侧，但不按「推进动作」限工具 / 关插件 */
  revise?: boolean;
  /** 已有产物上的改稿 / 重做：排队时也要带上，否则出队后会丢掉收紧预算 */
  rework?: boolean;
  /** 先给建议、等确认那轮记下的步骤：用户下一句拍板时按这个绑产物，不靠「最近一份」猜 */
  pendingStep?: StepRef;
}

/** 推进任务时选的步骤：id（analysis / plan / build … 或自定义动作的 id）和显示名 */
export interface StepRef {
  id: string;
  name: string;
}

export interface Turn {
  id: string;
  role: "user" | "assistant";
  text: string;
  /** 用户这条消息附带的图片（本机文件路径） */
  images?: string[];
  /** 用户这条消息附带的粘贴文本文件（对话里只显示文件卡片，全文发送时才读出来给模型） */
  pastes?: PasteRef[];
  /** 用户消息带步骤：推进动作，或右侧追问绑到当前产物（revise）以便同步左侧 */
  step?: StepRef;
  /** true = 右侧自由追问同步某步产物；事件流仍显示用户原话，且不按推进动作限工具 */
  revise?: boolean;
  /** 用户这条是「先给建议、确认后再写入」：记下建议关于哪一步，下一轮拍板时绑它 */
  pendingStep?: StepRef;
  /** 系统自动发送的轮次（如产物轮没答完问题的自动补答）：不是用户打的，界面上标「系统」、不进提问时间线 */
  auto?: boolean;
  /** 用户原话的补充部分（text 是合成模板时存补充原文，判断问句 / 拆多问用它，不看模板） */
  question?: string;
  provider?: string;
  events: HarnessEvent[];
  /** 每个事件到达的时间（和 events 一一对应），用来显示已运行多久、多久没有新输出 */
  times?: number[];
  /** 这一轮开始运行的时间 */
  startedAt?: number;
  status?: "running" | "done" | "error" | "aborted";
  traceFile?: string;
  /** 这一轮的运行 id（取改动的 diff 正文用） */
  runId?: string;
  /** 这一轮改了哪些文件（工作区是 git 仓库、且有改动时才有） */
  changes?: FileChangeDTO[];
  /** 这一轮新产生、已自动清掉的临时文件 */
  cleaned?: string[];
  /** 这一轮用掉的 token 总数（外部 Agent 没报用量时没有） */
  tokens?: number;
  /** 失败前自动重试次数（试满为 3）：失败框据此说明「已自动重试 N 次仍失败」 */
  retries?: number;
}

export interface Session {
  id: string;
  title: string;
  provider: string;
  /** 本对话临时选用的模型（不改全局配置） */
  model?: string;
  /** 本对话临时选用的思考强度（low / medium / high / max；不改全局配置，空 = 跟随设置） */
  effort?: string;
  /** 用户在该对话里手动选过 provider/model/effort：之后改全局默认不再改这个对话（没标记 = 创建时继承的默认，全局变了就跟着变） */
  locked?: boolean;
  /** 本对话关闭的工具 */
  disabledTools?: string[];
  workspace?: string;
  /** 标题固定（任务对话用需求名，不被第一句话覆盖） */
  fixedTitle?: boolean;
  /** 侧边栏置顶 */
  pinned?: boolean;
  pinnedAt?: number;
  /** 挂起：先放一边，以后再打开继续 */
  suspended?: boolean;
  history: Msg[];
  turns: Turn[];
  updated: number;
}

export interface ChatSendOpts {
  fresh?: boolean;
  images?: string[];
  pastes?: PasteRef[];
  step?: StepRef;
  revise?: boolean;
  /** 先确认再写入那轮记下的步骤（下一轮拍板绑它） */
  pendingStep?: StepRef;
  /** 系统自动发送（补答等）：不是用户打的字，显示时标「系统」 */
  auto?: boolean;
  /** 用户原话（与 text 不同时用它拆多问：text 是合成的步骤模板时传用户补充指令） */
  question?: string;
  /** 已有产物上的改稿：收紧工具预算，别再整仓重探 */
  rework?: boolean;
  /** 失败 / 中断后点「继续」：即使正文还是原问题，也补上「接着做」指令 */
  resume?: boolean;
  sid?: string;
  groupReq?: string;
  /** 这一轮的工作目录（任务页传入：隔记工作区 / 原仓目录，不等 session.workspace 异步刷新） */
  workspace?: string;
  /** 额外可写根（任务多仓的其它工作区目录） */
  workspaceRoots?: string[];
}

/** 已上屏未开跑的一轮：任务页先把消息放进对话框（立刻可见），准备工作跑完再 runTurn 开跑 */
export interface AppendedTurn {
  key: string;
  sid: string;
  cur?: Session;
  provider: string;
  workspace?: string;
  model?: string;
  effort?: string;
  disabledTools: string[];
  history: Msg[];
}

const KEY = "harness.sessions.v1";

let seq = 0;
export const uid = () => `r${Date.now().toString(36)}${++seq}`;

export const isRunning = (s?: Session | null) => !!s?.turns.some(t => t.status === "running");

function load(key: string): Session[] {
  try {
    const raw = localStorage.getItem(key) ?? "[]";
    const arr = JSON.parse(raw) as Session[];
    const fixed = arr.map(s => ({
      ...s,
      // 上次退出时仍在运行的任务，视为已中断
      turns: s.turns.map(t => (t.status === "running" ? { ...t, status: "aborted" as const, text: t.text || "（应用关闭，运行已中断）" } : t)),
    }));
    // 顺手压掉旧版本攒下的流式事件，避免下次开机再卡
    return slim(fixed);
  } catch {
    return [];
  }
}

/** storageKey：不同用途（主对话 / AI 助手面板）用各自的存档，互不干扰 */
export function useChatStore(state: AppState, storageKey = KEY) {
  // 启动时未手动锁定过的会话直接对齐当前全局默认（旧存档没有 locked 字段也按未锁定）：全局早就切好的存量会话不会再触发「默认变化」那一刻的迁移，不在启动补这一步就会一直钉在创建时的旧默认上。手动选过（locked）的保持不动。
  const [sessions, setSessions] = useState<Session[]>(() => applyDefaultProvider(load(storageKey), state.defaultProvider));
  const [activeId, setActiveId] = useState<string | null>(null);
  const [draftProvider, setDraftProvider] = useState(state.defaultProvider);
  const [draftWorkspace, setDraftWorkspace] = useState<string | undefined>();
  const [draftModel, setDraftModel] = useState<string | undefined>();
  const [draftEffort, setDraftEffort] = useState<string | undefined>();
  const [draftDisabled, setDraftDisabled] = useState<string[]>([]);
  /** 还没发第一句时用户手动选过 provider/model/effort：第一个会话创建时把这个标记继承过去，避免被随后的全局变化带走 */
  const draftLocked = useRef(false);
  const ref = useRef(sessions);
  ref.current = sessions;

  // 持久化（防抖）；运行中拉长间隔，避免一边流式一边 JSON.stringify 大对象卡输入
  useEffect(() => {
    const t = setTimeout(() => {
      try {
        localStorage.setItem(storageKey, JSON.stringify(slim(sessions)));
      } catch {
        /* 配额满了就算了 */
      }
    }, sessions.some(s => isRunning(s)) ? 8000 : 800);
    return () => clearTimeout(t);
  }, [sessions, storageKey]);

  // 运行事件按 runKey 归到对应会话，切到别的会话也不丢
  // 流式增量先攒着再合并进 state（~100ms），并在内存里合并连续 agent_progress，减轻重渲染
  const pending = useRef(new Map<string, Array<{ event: HarnessEvent; at: number }>>());
  const pendingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushEvents = useRef(() => {});
  flushEvents.current = () => {
    if (pendingTimer.current) clearTimeout(pendingTimer.current);
    pendingTimer.current = null;
    const batch = pending.current;
    if (!batch.size) return;
    pending.current = new Map();
    setSessions(ss =>
      ss.map(s =>
        s.turns.some(t => batch.has(t.id))
          ? {
              ...s,
              turns: s.turns.map(t => {
                const b = batch.get(t.id);
                if (!b) return t;
                const events = slimEvents([...t.events, ...b.map(x => x.event)], true);
                return { ...t, events, times: undefined };
              }),
            }
          : s,
      ),
    );
  };
  useEffect(() => {
    const off = api.onRunEvent((key, event) => {
      const list = pending.current.get(key);
      if (list) list.push({ event, at: Date.now() });
      else pending.current.set(key, [{ event, at: Date.now() }]);
      if (!pendingTimer.current) pendingTimer.current = setTimeout(() => flushEvents.current(), 100);
    });
    return () => {
      off();
      flushEvents.current();
    };
  }, []);

  // 在设置里换了全局使用的 Agent：新对话默认跟随；已有对话里没手动锁定过的也跟着换（手动选过 provider/model/effort 的保持各自的选择）
  const lastDefault = useRef(state.defaultProvider);
  useEffect(() => {
    if (lastDefault.current !== state.defaultProvider) {
      lastDefault.current = state.defaultProvider;
      setDraftProvider(state.defaultProvider);
      setDraftModel(undefined);
      setDraftEffort(undefined);
      draftLocked.current = false;
      setSessions(ss => applyDefaultProvider(ss, state.defaultProvider));
    }
  }, [state.defaultProvider]);

  // provider 被删除/不可用时回退
  useEffect(() => {
    if (!state.providers.some(p => p.name === draftProvider)) setDraftProvider(state.defaultProvider);
  }, [state.providers, state.defaultProvider, draftProvider]);

  const active = useMemo(() => sessions.find(s => s.id === activeId) ?? null, [sessions, activeId]);
  const provider = active?.provider ?? draftProvider;
  const workspace = active ? active.workspace : draftWorkspace;
  const model = active ? active.model : draftModel;
  const effort = active ? active.effort : draftEffort;
  const disabledTools = active ? (active.disabledTools ?? []) : draftDisabled;

  const setProvider = useCallback(
    (p: string) => {
      setDraftProvider(p);
      setDraftModel(undefined);
      setDraftEffort(undefined);
      draftLocked.current = true;
      if (activeId) setSessions(ss => ss.map(s => (s.id === activeId ? { ...s, provider: p, model: undefined, effort: undefined, locked: true } : s)));
    },
    [activeId],
  );
  const setModel = useCallback(
    (m: string | undefined) => {
      setDraftModel(m);
      draftLocked.current = true;
      if (activeId) setSessions(ss => ss.map(s => (s.id === activeId ? { ...s, model: m, locked: true } : s)));
    },
    [activeId],
  );
  const setEffort = useCallback(
    (e: string | undefined) => {
      setDraftEffort(e);
      draftLocked.current = true;
      if (activeId) setSessions(ss => ss.map(s => (s.id === activeId ? { ...s, effort: e, locked: true } : s)));
    },
    [activeId],
  );
  const setDisabledTools = useCallback(
    (names: string[]) => {
      setDraftDisabled(names);
      if (activeId) setSessions(ss => ss.map(s => (s.id === activeId ? { ...s, disabledTools: names } : s)));
    },
    [activeId],
  );
  const setWorkspace = useCallback(
    (w: string) => {
      setDraftWorkspace(w);
      if (activeId) setSessions(ss => ss.map(s => (s.id === activeId ? { ...s, workspace: w } : s)));
    },
    [activeId],
  );

  /** 改指定对话的工作区（任务用：每个任务自己的独立工作区，不碰草稿里的默认工作区，免得串到别的任务） */
  const setSessionWorkspace = useCallback((sid: string, w: string) => setSessions(ss => ss.map(s => (s.id === sid && s.workspace !== w ? { ...s, workspace: w } : s))), []);

  /** 发送前被停止的一轮 key（任务页先上屏、准备工作期间点了停止）：runTurn 开跑前先看它，被停了就不真的发 */
  const abortedKeys = useRef<Set<string>>(new Set());
  /** 已真正调起后台运行的一轮 key（runTurn 里登记）：没登记的还停在界面侧的准备阶段，点停止要立刻落中断态，点了才有反应 */
  const startedKeys = useRef<Set<string>>(new Set());
  /** 已上屏待开跑的轮次 key（appendTurn 同步登记）：runTurn 开跑前查它，不要只看 ref.current——ref 要等 React 提交后才更新，同一 tick 里 appendTurn 后直接 runTurn（普通发送、队列连发、定时发送）必然读到旧值，曾把整轮运行静默丢掉、永远停在「准备中」 */
  const appendedKeys = useRef<Set<string>>(new Set());
  /** 每会话上一轮的收尾原因：排队消息只在正常完成（final）后自动连发；中止/出错后保留在队列里等用户决定，绝不静默丢 */
  const lastSettle = useRef(new Map<string, QueueSettle>());

  /** 只上屏不发送：把用户这条和「运行中」的 AI 占位加进对话框，返回开跑所需的上下文（任务页用它先让消息可见，不等准备工作） */
  const appendTurn = useCallback(
    (text: string, opts?: ChatSendOpts): AppendedTurn | undefined => {
      // sid：指定发到哪个对话（飞书群里的消息要进任务自己的对话，不管当前打开的是哪个）；groupReq：这一轮是群里问的，结果由主进程回复到群里
      const cur = ref.current.find(s => s.id === (opts?.sid ?? activeId));
      if (isRunning(cur)) return undefined;
      const key = uid();
      appendedKeys.current.add(key);
      const sid = cur?.id ?? uid();
      const prov = cur?.provider ?? draftProvider;
      const ws = opts?.workspace ?? (cur ? cur.workspace : draftWorkspace);
      const mdl = cur ? cur.model : draftModel;
      const eff = cur ? cur.effort : draftEffort;
      const off = cur ? (cur.disabledTools ?? []) : draftDisabled;
      // fresh：这一轮不带之前的对话（开全新上下文），跑完后后续轮次接着这一轮继续
      const history = opts?.fresh ? [] : (cur?.history ?? []);
      const newTurns: Turn[] = [
        { id: uid(), role: "user", text, events: [], ...(opts?.images?.length ? { images: opts.images } : {}), ...(opts?.pastes?.length ? { pastes: opts.pastes } : {}), ...(opts?.step ? { step: opts.step } : {}), ...(opts?.revise ? { revise: true } : {}), ...(opts?.pendingStep ? { pendingStep: opts.pendingStep } : {}), ...(opts?.auto ? { auto: true } : {}), ...(opts?.question ? { question: opts.question } : {}) },
        { id: key, role: "assistant", text: "", provider: prov, events: [], times: [], startedAt: Date.now(), status: "running" },
      ];
      if (cur) {
        // 点「新建对话」时已经建好了空对话：第一次发送时用这句话当标题
        const title = text.replace(/\s+/g, " ").slice(0, 40);
        setSessions(ss => ss.map(s => (s.id === sid ? { ...s, title: s.turns.length === 0 && !s.fixedTitle ? title : s.title, turns: [...s.turns, ...newTurns], updated: Date.now() } : s)));
      } else {
        const s: Session = { id: sid, title: text.replace(/\s+/g, " ").slice(0, 40), provider: prov, model: mdl, effort: eff, locked: draftLocked.current || undefined, disabledTools: off, workspace: ws, history: [], turns: newTurns, updated: Date.now() };
        draftLocked.current = false;
        setSessions(ss => [s, ...ss]);
        setActiveId(sid);
      }
      return { key, sid, cur, provider: prov, workspace: ws, model: mdl, effort: eff, disabledTools: off, history };
    },
    [activeId, draftProvider, draftWorkspace, draftModel, draftEffort, draftDisabled],
  );

  /** 真正开跑：拼输入、调后台、把结果落回这条已上屏的轮次 */
  const runTurn = useCallback(
    async (ctx: AppendedTurn, text: string, onFinished?: () => void, runInput?: string, opts?: ChatSendOpts) => {
      const { key, sid } = ctx;
      const cur = ctx.cur;
      const prov = ctx.provider;
      const ws = ctx.workspace;
      const mdl = ctx.model;
      const eff = ctx.effort;
      const off = ctx.disabledTools;
      const history = ctx.history;
      if (abortedKeys.current.delete(key)) {
        appendedKeys.current.delete(key);
        lastSettle.current.set(sid, "aborted");
        setSessions(ss => ss.map(s => (s.id !== sid ? s : { ...s, turns: s.turns.map(t => (t.id === key ? { ...t, status: "aborted" as const, text: "已停止（发送前取消）" } : t)) })));
        onFinished?.();
        return;
      }
      if (!appendedKeys.current.delete(key) && !ref.current.find(s => s.id === sid)?.turns.some(t => t.id === key)) {
        // 既没登记过、已提交状态里也没有：这轮根本没上屏（会话被删等）。绝不静默返回——按失败结算并回调，否则轮次永远停在「运行中」、排队消息也永远发不出去
        lastSettle.current.set(sid, "error");
        onFinished?.();
        return;
      }

      // 同步到飞书智能体用的标题：任务里的对话用任务名 + 步骤，普通对话用对话标题
      const mirrorTitle = [cur?.title && (cur.turns.length > 0 || cur.fixedTitle) ? cur.title : text.replace(/\s+/g, " ").slice(0, 40), opts?.step?.name].filter(Boolean).join(" · ");
      let r: Awaited<ReturnType<typeof api.run>>;
      startedKeys.current.add(key);
      try {
        // 群里别人 @ 机器人问过、答过的（上次运行之后新记的）：补给模型当背景，追问时接得上
        // 「继续」/ 点续跑：把上一轮做到哪了整理给模型，并带上已写入 history 的工具过程，接着做而不是重开
        // 推进动作：关插件；右侧追问同步产物（revise）：保留插件
        const asAction = !!opts?.step && !opts?.revise;
        // 短确认只给一句速度提示（不限制工具次数；工具调用的次数额度已全部取消）
        const statusCheck = !opts?.step && isStatusCheck(text);
        const paceHint = statusCheck
          ? "\n\n用户在确认上一轮改完没有。先看对话里已有结论，不够再 git status / diff --stat 看一眼；是就是、还差什么就直说，不用重新实现、编译或全仓重搜，也不用拉飞书文档/wiki。\n"
          : !opts?.step
            ? "\n\n这是自由对话，像正常聊天一样回：先回应用户这句话——问了什么就答什么（确认类就确认，问为什么、合不合理就讲清依据），再补充结论、改了什么、验证情况；关键判断别只甩结论，把依据和取舍说一句（查到了什么、为什么这么定、否掉了哪个备选），不确定的直说并说靠什么能定；简单事几句带过，问题需要展开时就正常展开，别硬压篇幅。别每轮都以「待确认 / 未确定 / 下一步建议」之类的清单结尾，没进展就别硬列；不确定的直说并给依据，不要编。用户让你加 / 改东西就直接做完再报结果（已经交代过的事不要再问一遍确认，也不要以「你确认我就改」结尾等确认）；小细节按合理默认处理，不要摆出来让用户确认。业务上有多种处理、需求没写清怎么处理、关键改动（不好撤销、改契约口径、影响范围大）时，必须先用提问工具带选项问清楚再动，不要只在回复正文里写一句确认句；用户要求先给建议再确认写入时，先把建议说清楚，确认前不要改产物、不要写进文档。用户一句话里有多个问题时，先自行拆开分析，每个问题都要回答，不受篇幅限制。确需查证时先看对话和已有产物，缺什么再查，别为小事全仓重搜、反复拉 wiki。\n"
            : "";
        const lastRun = lastRunFromTurns(cur?.turns ?? []);
        const cont = opts?.fresh ? undefined : parseContinue(text);
        const resumeBlock = cont
          ? continuePrompt(lastRun, cont.extra)
          : opts?.resume && lastRun
            ? continuePrompt(lastRun, "")
            : "";
        const input = groupCatchUp(cur?.turns ?? []) + resumeBlock + paceHint + (runInput ?? text) + pasteBlock(opts?.pastes);
        r = await api.run({ runKey: key, ...(opts?.groupReq ? { groupReq: opts.groupReq } : { mirror: { title: mirrorTitle, question: opts?.question ?? text } }), input, images: opts?.images?.length ? opts.images : undefined, provider: prov, history, workspace: ws, ...(opts?.workspaceRoots?.length ? { workspaceRoots: opts.workspaceRoots.slice(0, 8) } : {}), model: mdl, effort: eff, disabledTools: off.length ? off : undefined, sessionKey: sid, ...(opts?.fresh ? { fresh: true } : {}), ...(asAction && skipPluginsFor(opts?.step?.id) ? { noPlugins: true } : { pluginTexts: [text, ...(cur?.turns ?? []).filter(t => t.role === "user").slice(-4).reverse().map(t => t.text)] }) });
      } catch (e: any) {
        // 主进程那边崩了 / 通道断了：不能让这一轮永远停在「运行中」，按失败处理并给出原因
        r = { reason: "error", text: "", error: `和后台的连接出问题了：${e?.message ?? e}`, steps: 0, tokens: 0, messages: history, traceFile: "", runId: "" } as Awaited<ReturnType<typeof api.run>>;
      }
      startedKeys.current.delete(key);
      const status = r.reason === "final" ? "done" : r.reason === "aborted" ? "aborted" : "error";
      lastSettle.current.set(sid, r.reason === "final" ? "final" : r.reason === "aborted" ? "aborted" : "error");
      flushEvents.current(); // 还攒着的事件先落进去，再标记这一轮结束
      setSessions(ss =>
        ss.map(s =>
          s.id !== sid
            ? s
            : {
                ...s,
                updated: Date.now(),
                // 中断 / 失败也留下工具过程，下一轮「继续」才能接着做（Cursor 靠会话续接，模型靠这段 history）
                history: historyAfterRun(r.reason, r.messages, s.history),
                turns: s.turns.map(t =>
                  t.id === key
                    ? {
                        ...t,
                        status,
                        traceFile: r.traceFile,
                        ...(r.runId ? { runId: r.runId } : {}),
                        ...(r.changes?.length ? { changes: r.changes } : {}),
                        ...(r.cleaned?.length ? { cleaned: r.cleaned } : {}),
                        ...(r.tokens > 0 ? { tokens: r.tokens } : {}),
                        ...(r.retries ? { retries: r.retries } : {}),
                        text: r.reason === "final" ? r.text || "（模型没有返回内容）" : `${r.error ?? r.reason}${r.text ? "\n\n" + r.text : ""}`,
                      }
                    : t,
                ),
              },
        ),
      );
      onFinished?.();
    },
    [],
  );

  /** 准备工作失败时把已上屏的一轮落成失败（任务页在开跑前出错用，别让它永远停在「运行中」） */
  const failAppended = useCallback((ctx: AppendedTurn, message: string) => {
    abortedKeys.current.delete(ctx.key);
    appendedKeys.current.delete(ctx.key);
    startedKeys.current.delete(ctx.key);
    lastSettle.current.set(ctx.sid, "error");
    setSessions(ss => ss.map(s => (s.id !== ctx.sid ? s : { ...s, turns: s.turns.map(t => (t.id === ctx.key ? { ...t, status: "error" as const, text: message } : t)) })));
  }, []);

  const send = useCallback(
    async (text: string, onFinished?: () => void, runInput?: string, opts?: ChatSendOpts) => {
      const ctx = appendTurn(text, opts);
      if (ctx) await runTurn(ctx, text, onFinished, runInput, opts);
    },
    [appendTurn, runTurn],
  );

  const abort = useCallback(
    (sid: string) => {
      const s = ref.current.find(x => x.id === sid);
      const t = s?.turns.find(x => x.status === "running");
      if (!t) return;
      abortedKeys.current.add(t.id); // 已上屏还没开跑的轮次：记下取消，runTurn 开跑前拦住
      void api.abort(t.id);
      // 还没真的开跑（停在界面侧准备阶段：校分支 / 建工作区 / 查状态）：立刻落中断态——只记标记、等准备跑完才生效的话，准备慢时点停止看起来就像没点一样
      if (!startedKeys.current.has(t.id)) {
        setSessions(ss => ss.map(x => (x.id !== sid ? x : { ...x, turns: x.turns.map(y => (y.id === t.id ? { ...y, status: "aborted" as const, text: "已停止（发送前取消）" } : y)) })));
      }
    },
    [],
  );

  const remove = useCallback(
    (sid: string) => {
      abort(sid);
      for (const t of ref.current.find(s => s.id === sid)?.turns ?? []) appendedKeys.current.delete(t.id);
      setSessions(ss => ss.filter(s => s.id !== sid));
      setActiveId(a => (a === sid ? null : a));
    },
    [abort],
  );

  /** 新建一个空对话并切过去：每点一次「新建对话」就多一个；可指定工作区（如某个代码仓库） */
  const newChat = useCallback(
    (ws?: string, opt?: { title?: string; bare?: boolean }) => {
      const id = uid();
      const s: Session = { id, title: opt?.title ?? "新对话", fixedTitle: opt?.title ? true : undefined, provider: draftProvider, model: draftModel, effort: draftEffort, locked: draftLocked.current || undefined, disabledTools: draftDisabled, workspace: opt?.bare ? ws : (ws ?? draftWorkspace), history: [], turns: [], updated: Date.now() };
      draftLocked.current = false;
      setSessions(ss => [s, ...ss]);
      setActiveId(id);
      return id;
    },
    [draftProvider, draftModel, draftEffort, draftDisabled, draftWorkspace],
  );
  const newChatWith = useCallback((ws: string) => newChat(ws), [newChat]);

  // AI 还在运行时按回车：消息先排队，这一轮结束后自动发出（每个对话各自排队，按顺序一条条发）
  const [queues, setQueues] = useState<Record<string, QueuedMsg[]>>({});
  const queued = activeId ? (queues[activeId] ?? []) : [];
  const queuesRef = useRef(queues);
  queuesRef.current = queues;
  /** 上一轮中止/出错后队列被保留下来（不自动发）：界面据此提示「点立即发送逐条送达」 */
  const queuePaused = isQueuePaused(activeId ? lastSettle.current.get(activeId) : undefined, queued.length, isRunning(active));
  const enqueue = useCallback(
    (text: string, onFinished?: () => void, runInput?: string, images?: string[], step?: StepRef, pastes?: PasteRef[], sid?: string, revise?: boolean, rework?: boolean, pendingStep?: StepRef) => {
      const id = sid ?? activeId;
      if (id) {
        setQueues(q => ({
          ...q,
          [id]: [
            ...(q[id] ?? []),
            {
              text,
              onFinished,
              runInput,
              images,
              step,
              pastes,
              ...(revise ? { revise: true } : {}),
              ...(rework ? { rework: true } : {}),
              ...(pendingStep ? { pendingStep } : {}),
            },
          ],
        }));
      }
    },
    [activeId],
  );
  const dequeue = useCallback((i: number) => activeId && setQueues(q => ({ ...q, [activeId]: (q[activeId] ?? []).filter((_, k) => k !== i) })), [activeId]);
  /** 改排队中的某一条：文字换成新的；发给 AI 的完整内容里（前面带着上下文）也要把这句话同步换掉 */
  const editQueued = useCallback(
    (i: number, text: string) => {
      if (!activeId) return;
      setQueues(q => ({ ...q, [activeId]: (q[activeId] ?? []).map((m, k) => (k === i ? applyQueuedEdit(m, text) : m)) }));
    },
    [activeId],
  );
  /** 排队消息出队时带的发送选项：和入队时存的字段一一对应（自动连发 / 立即发送共用） */
  const queuedOpts = (m: QueuedMsg): ChatSendOpts | undefined =>
    m.images?.length || m.pastes?.length || m.step || m.revise || m.rework || m.pendingStep
      ? {
          ...(m.images?.length ? { images: m.images } : {}),
          ...(m.pastes?.length ? { pastes: m.pastes } : {}),
          ...(m.step ? { step: m.step } : {}),
          ...(m.revise ? { revise: true } : {}),
          ...(m.rework ? { rework: true } : {}),
          ...(m.pendingStep ? { pendingStep: m.pendingStep } : {}),
        }
      : undefined;
  useEffect(() => {
    if (!activeId || isRunning(active)) return;
    // 只有上一轮正常完成才自动连发下一条：中止（点了停止）/ 出错后排队消息保留在队列里、不替用户决定
    //（自动连发会把攒的几条在不知不觉中全发出去，像被吞了一样没了）
    if (!shouldAutoSendQueued(lastSettle.current.get(activeId))) return;
    const [first, ...rest] = queues[activeId] ?? [];
    if (!first) return;
    setQueues(q => ({ ...q, [activeId]: rest }));
    void send(first.text, first.onFinished, first.runInput, queuedOpts(first));
  }, [queues, active, activeId, send]);

  /** 立即发送队列里的某一条（队列项的「立即发送」）：没在跑就直接发；正在跑就挪到队首，等本轮正常收尾后先发它 */
  const sendQueuedNow = useCallback(
    (i: number) => {
      const id = activeId;
      if (!id) return;
      const item = queuesRef.current[id]?.[i];
      if (!item) return;
      const running = isRunning(ref.current.find(s => s.id === id));
      setQueues(q => {
        const list = (q[id] ?? []).filter((_, k) => k !== i);
        return { ...q, [id]: running ? [item, ...list] : list };
      });
      if (!running) void send(item.text, item.onFinished, item.runInput, queuedOpts(item));
    },
    [activeId, send],
  );

  // Agent 设的定时到点（主进程里计时）：把它留的话发回设定时的那个对话；那一轮还在跑就排队，等结束后再发
  const sendRef = useRef(send);
  sendRef.current = send;
  useEffect(
    () =>
      api.onRunScheduled(m => {
        const s = ref.current.find(x => x.id === m.sessionKey);
        if (!s) return; // 不在这个存档里（任务页和对话页各有一份），或对话已被删除
        const text = `⏰ 定时「${m.title}」到点了`;
        if (isRunning(s)) setQueues(q => ({ ...q, [s.id]: [...(q[s.id] ?? []), { text, runInput: m.text }] }));
        else void sendRef.current(text, undefined, m.text, { sid: s.id });
      }),
    [],
  );

  /**
   * 飞书群里的一问一答（群成员 @ 机器人、主进程里答的）：记进指定对话（任务的事件流），只是记录，不触发运行。
   * 问题带「[群消息·谁]」前缀，回答放成一段已完成的 AI 回复。
   */
  /** 改对话字段（置顶 / 挂起等）；默认不碰 updated，免得排序乱跳 */
  const patch = useCallback((sid: string, p: Partial<Session>, touch = false) => {
    setSessions(ss => ss.map(s => (s.id === sid ? { ...s, ...p, ...(touch ? { updated: Date.now() } : {}) } : s)));
  }, []);

  const recordGroup = useCallback((sid: string, e: { tag: string; question: string; answer: string; ok: boolean; startedAt: number; endedAt: number; tokens?: number }) => {
    const turns: Turn[] = [
      { id: uid(), role: "user", text: `${e.tag} ${e.question}`, events: [] },
      {
        id: uid(),
        role: "assistant",
        text: e.answer,
        provider: "飞书群",
        events: e.ok ? [{ type: "agent_progress", kind: "text", line: e.answer }] : [{ type: "agent_progress", kind: "error", line: e.answer }],
        times: [e.endedAt],
        startedAt: e.startedAt,
        status: e.ok ? "done" : "error",
        ...(e.tokens ? { tokens: e.tokens } : {}),
      },
    ];
    setSessions(ss => ss.map(s => (s.id === sid ? { ...s, turns: [...s.turns, ...turns], updated: Date.now() } : s)));
  }, []);

  // AI 运行中向操作人提的问题：等回答，回答 / 跳过 / 运行结束后移走
  const [asks, setAsks] = useState<AskRequest[]>([]);
  useEffect(() => {
    const off = api.onAsk(r => setAsks(a => (a.some(x => x.id === r.id) ? a : [...a, r])));
    // 订阅之前就已经发出的提问（切页 / 重启后重挂载）补拉回来，否则卡片消失、Agent 却还在等
    void api
      .askList()
      .then(list => {
        if (list?.length) setAsks(a => [...a, ...list.filter(r => !a.some(x => x.id === r.id))]);
      })
      .catch(() => {}); // 失败不阻塞界面：显示空态/旧数据，下次刷新重试
    return off;
  }, []);
  const answerAsk = useCallback((id: string, answers: Array<{ id: string; picked: string[]; text?: string }> | null) => {
    setAsks(a => a.filter(x => x.id !== id));
    return api.respondAsk(id, answers);
  }, []);

  return { sessions, active, activeId, setActiveId, provider, workspace, model, effort, disabledTools, setProvider, setModel, setEffort, setDisabledTools, setWorkspace, setSessionWorkspace, newChat, newChatWith, send, appendTurn, runTurn, failAppended, abort, remove, patch, asks, answerAsk, queued, enqueue, dequeue, editQueued, sendQueuedNow, queuePaused, recordGroup };
}

export type ChatStore = ReturnType<typeof useChatStore>;
