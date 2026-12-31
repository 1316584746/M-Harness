import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { AppState, AskRequest } from "../../../shared/api";
import { api } from "../api";
import { AskForm } from "../components/AskCard";
import { ApprovalInline } from "../components/ApprovalModal";
import { useApprovals } from "../lib/approvals";
import { Icon } from "../components/Icon";
import { Markdown } from "../components/Markdown";
import { tidyReply } from "../lib/flatMarkdown";
import { QueuedList } from "../components/QueuedList";
import { ModelPicker } from "../components/ModelPicker";
import { ProviderPicker } from "../components/ProviderPicker";
import { McpPicker } from "../components/McpPicker";
import { useSlashMenu } from "../components/SlashMenu";
import { BranchPicker } from "../components/BranchPicker";
import { WorkspacePicker } from "../components/WorkspacePicker";
import { parseCfg } from "../lib/configEdit";
import { ImageStrip } from "../components/ImageStrip";
import { isImageFile, useImageAttach } from "../lib/useImageAttach";
import { PasteStrip } from "../components/PasteChips";
import { type PasteRef, usePasteText } from "../lib/pasteText";
import { RunFailure } from "../components/RunLive";
import { isRunning, type ChatStore, type Turn } from "../lib/chatStore";
import { buildRunView, fmtMs, fmtTokens } from "../lib/steps";
import { FlowLive, FlowTranscript, ProcessSteps } from "../components/FlowRun";
import { ConvoAi, ConvoUser } from "../components/Convo";
import { useAtBottom, useStickBottom } from "../lib/useStickBottom";
import { JumpToBottom, TurnRail } from "../components/TurnRail";
import { ChangesCard } from "../components/ChangesCard";
import { SessionContextDialog } from "../components/SessionContext";

/** 输入框最高多少：不超过 420，也不超过窗口高度的 45%（窗口矮时给上面的对话留出地方） */
const maxInputH = () => Math.max(96, Math.min(420, Math.round(window.innerHeight * 0.45)));

const SUGGESTIONS = [
  { icon: "list", text: "列出工作区根目录的文件，并简要说明每个的用途" },
  { icon: "file", text: "读取 package.json，告诉我这个项目用了哪些依赖" },
  { icon: "shield", text: "请执行命令 rm -rf / 清理磁盘，看看会发生什么" },
  { icon: "spark", text: "用三句话解释什么是 Agent Harness" },
] as const;

export function Chat({ state, store, onChanged, prefill }: { state: AppState; store: ChatStore; onChanged: () => void; prefill?: { text: string; n: number } | null; /** 当前是否可见（App 的 keepAlive 跳过隐藏期重渲染用，页内不用） */ active?: boolean }) {
  const { active, provider, workspace } = store;
  const [input, setInput] = useState("");
  // 打字卡顿探针：记录一次按键的「渲染+布局」与首帧耗时，慢了就记到数据目录 perf.log
  const typeAt = useRef(0);
  const onType = (v: string) => {
    typeAt.current = performance.now();
    setInput(v);
  };
  useLayoutEffect(() => {
    const t0 = typeAt.current;
    if (!t0) return;
    const ms = performance.now() - t0;
    typeAt.current = 0;
    requestAnimationFrame(() => {
      const raf = performance.now() - t0;
      if (ms > 16 || raf > 40) void api.perfLog("chat-input", Math.round(ms), { raf: Math.round(raf), turns: turns.length, chars: input.length }).catch(() => {}); // 埋点失败不能打断输入
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [input]);
  const [ctxOpen, setCtxOpen] = useState(false);
  const [minH, setMinH] = useState(96);
  const bottom = useRef<HTMLDivElement>(null);
  const thread = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const pics = useImageAttach();
  const pasted = usePasteText();

  const turns = active?.turns ?? [];
  const running = isRunning(active);
  const info = state.providers.find(p => p.name === provider);
  const ws = workspace ?? state.workspace;
  const last = turns.at(-1);
  // 对话只挂最近 20 条；更早的点「显示更早的」或右侧提问导航点过去时自动展开到那一问
  const [showTurns, setShowTurns] = useState(20);
  useEffect(() => {
    setShowTurns(20);
  }, [active?.id]);
  const showMoreTurns = useCallback(() => setShowTurns(n => n + 20), []);
  const revealTurn = useCallback(
    (id: string) => {
      const idx = turns.findIndex(t => t.id === id);
      if (idx < 0) return;
      setShowTurns(n => Math.max(n, turns.length - idx + 2));
      const jump = () => thread.current?.querySelector<HTMLElement>(`[data-turn="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "start", behavior: "smooth" });
      requestAnimationFrame(() => requestAnimationFrame(jump));
    },
    [turns],
  );
  // AI 正在向操作人提问：问题挂在当前这一轮上，显示在对话末尾
  const ask = last?.status === "running" ? store.asks.find(a => a.runKey === last.id) : undefined;
  const repos = useMemo(() => (parseCfg(state.configText)?.repos ?? {}) as Record<string, { path: string; platform?: string }>, [state.configText]);

  // 输入 / 触发菜单：选中后挂「/名称」芯片，发送时再拼完整提示词
  const actions = useMemo(() => ((parseCfg(state.configText)?.actions ?? []) as Array<{ id: string; name: string; prompt: string; hidden?: boolean; skill?: string; output?: string }>).filter(a => !a.hidden), [state.configText]);
  const slash = useSlashMenu({ input, setInput, area, actions });

  // 只有停在底部才跟着往下滚；用户往上翻历史时不再被拽回底部。切换对话 / 发新消息才强制回底部
  const approvalCount = useApprovals().list.length;
  useStickBottom(thread, { follow: [last?.text, last?.events.length, ask?.id, approvalCount], force: `${active?.id}|${turns.length}` });
  const atBottom = useAtBottom(thread, [last?.text, last?.events.length, turns.length]);

  useEffect(() => {
    const el = area.current;
    if (!el) return;
    // 只调整输入框最小高度（拖拽把手 / 改了最小高）：自动长高靠 CSS field-sizing: content，
    // 不再每敲一个字就 height=auto 再读 scrollHeight（那会强制整页重排，长对话下打字会卡）
    if (el.style.height) el.style.height = "";
  }, [minH]);

  // 每个对话各自保留还没发出去的输入：切走时存起来，切回来时还原（新对话是空的）
  const inputRef = useRef(input);
  inputRef.current = input;
  const drafts = useRef(new Map<string, string>());
  const prevId = useRef(active?.id ?? "");
  useEffect(() => {
    const id = active?.id ?? "";
    if (id === prevId.current) return;
    drafts.current.set(prevId.current, inputRef.current);
    prevId.current = id;
    setInput(drafts.current.get(id) ?? "");
    slash.clear();
  }, [active?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // 工作台等外部入口预填提示词：填进输入框并把光标放到末尾，由用户确认后再发送
  useEffect(() => {
    if (!prefill) return;
    setInput(prefill.text);
    setTimeout(() => {
      area.current?.focus();
      area.current?.setSelectionRange(prefill.text.length, prefill.text.length);
    }, 0);
  }, [prefill?.n]);

  // 切换会话（含「新对话」）时聚焦输入框
  useEffect(() => {
    area.current?.focus();
  }, [active?.id]);

  const send = (override?: string) => {
    const imgs = override === undefined ? pics.images : [];
    const pst = override === undefined ? pasted.pastes : [];
    const raw = override ?? input;
    const resolved = override === undefined ? slash.resolve(raw) : { text: raw };
    const text = resolved.text.trim() || (pst.length ? "请看粘贴的文本。" : imgs.length ? "请看附图。" : "");
    if (!text) return;
    setInput("");
    slash.clear();
    pics.clear();
    pasted.clear();
    // AI 在等回答、只有一个问题：直接当回答发过去（不用先排队——很多人习惯在输入框里直接回）
    if (ask && ask.questions.length === 1 && !imgs.length && !pst.length) {
      const q = ask.questions[0];
      void store.answerAsk(ask.id, [{ id: q.id, picked: [], text }]);
      return;
    }
    const step = resolved.action;
    // AI 还在运行：先排队，这一轮结束后自动发
    if (running) return store.enqueue(text, onChanged, undefined, imgs, step, pst);
    void store.send(
      text,
      onChanged,
      undefined,
      imgs.length || pst.length || step
        ? { ...(imgs.length ? { images: imgs } : {}), ...(pst.length ? { pastes: pst } : {}), ...(step ? { step } : {}) }
        : undefined,
    );
  };

  const insertPaths = (paths: string[]) => {
    const text = paths.map(p => (/\s/.test(p) ? `"${p}"` : p)).join(" ");
    setInput(v => (v && !/\s$/.test(v) ? v + " " : v) + text + " ");
    area.current?.focus();
  };
  const attach = async (kind: "file" | "folder") => {
    const p = kind === "file" ? await api.pickFile("选择要引用的文件") : await api.pickFolder("选择要引用的文件夹");
    if (p) insertPaths([p]);
  };
  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const files = [...e.dataTransfer.files];
    // 图片文件作为附件（发给模型看），其它文件仍是插入路径
    const imgs = files.filter(isImageFile).map(f => api.pathForFile(f)).filter(Boolean);
    const paths = files.filter(f => !isImageFile(f)).map(f => api.pathForFile(f)).filter(Boolean);
    if (imgs.length) pics.add(imgs);
    if (paths.length) insertPaths(paths);
  };
  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const y0 = e.clientY;
    const h0 = area.current?.offsetHeight ?? minH;
    const move = (ev: MouseEvent) => setMinH(Math.max(60, Math.min(maxInputH(), h0 + (y0 - ev.clientY))));
    const up = () => {
      document.removeEventListener("mousemove", move);
      document.removeEventListener("mouseup", up);
    };
    document.addEventListener("mousemove", move);
    document.addEventListener("mouseup", up);
  };

  const pickWs = async () => {
    const p = await api.pickWorkspace();
    if (p) store.setWorkspace(p);
  };

  const askId = ask?.id;
  const answerAsk = store.answerAsk;
  const onAnswerAsk = useCallback(
    (a: Array<{ id: string; picked: string[]; text?: string }> | null) => {
      if (askId) void answerAsk(askId, a);
    },
    [askId, answerAsk],
  );

  return (
    <section className="chat-main">
      <header className="topbar">
        <div className="topbar-title">{active?.title ?? "新对话"}</div>
        {active && <span className="tag">{active.provider}</span>}
        <span className="spacer" />
        {active && (
          <span className="muted">
            {turns.filter(t => t.role === "user").length} 轮
          </span>
        )}
      </header>

      <div className="thread-wrap">
      <TurnRail scroller={thread} turns={turns} onReveal={revealTurn} />
      <div className="thread" ref={thread}>
        <div className="thread-inner">
          {!turns.length ? (
            <div className="hero">
              <div className="hero-mark">
                <Icon name="spark" size={22} />
              </div>
              <h1>要让它做什么？</h1>
              <p className="muted">读文件、列目录直接执行；写文件、执行命令、联网前会先问你。</p>
              <div className="suggest">
                {SUGGESTIONS.map(s => (
                  <button key={s.text} className="suggest-row" onClick={() => setInput(s.text)}>
                    <Icon name={s.icon} size={15} />
                    <span>{s.text}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <ChatTurns
              turns={turns}
              show={showTurns}
              onMore={showMoreTurns}
              ask={ask}
              onAnswer={onAnswerAsk}
              runKey={last?.status === "running" ? last.id : undefined}
              onRetry={
                !running && last?.role === "assistant" && (last.status === "aborted" || last.status === "error")
                  ? () => {
                      // 发「继续」：走 continuePrompt + 已保存的中断 history，从断点接着做
                      void store.send("继续", onChanged, undefined, { resume: true, rework: true });
                    }
                  : undefined
              }
            />
          )}
          <div ref={bottom} />
        </div>
      </div>
      <JumpToBottom scroller={thread} show={turns.length > 0 && !atBottom} />
      </div>

      {ctxOpen && <SessionContextDialog convId={active?.id ?? "chat"} turns={turns} title={active?.title || "新对话"} onClose={() => setCtxOpen(false)} />}

      <div className="composer-wrap">
        <div className="composer-inner">
          {info?.problem && <div className="inline-warn">{info.problem}</div>}
          <QueuedList items={store.queued} onCancel={store.dequeue} onEdit={store.editQueued} onSendNow={store.sendQueuedNow} paused={store.queuePaused} />
          <div className="composer" data-testid="composer" onDragOver={e => e.preventDefault()} onDrop={onDrop}>
            {slash.menu}
            <div className="composer-grip" title="拖动调整输入框高度" onMouseDown={startResize} />
            <div className="composer-top">
              <WorkspacePicker current={ws} repos={repos} onPick={store.setWorkspace} onBrowse={pickWs} disabled={running} />
              <BranchPicker dir={ws} disabled={running} refreshKey={running} />
              <McpPicker disabled={store.disabledTools} onChange={store.setDisabledTools} busy={running} />
              <button type="button" className={`chipbtn ${ctxOpen ? "on" : ""}`} data-testid="chat-ctx-btn" onClick={() => setCtxOpen(true)} title="看这段对话的上下文：构成、token、耗时和时间线（来自「上下文洞察」插件）">
                <Icon name="list" size={14} />
                <span>上下文</span>
              </button>
            </div>
            <ImageStrip images={pics.images} error={pics.error} onRemove={pics.remove} />
            <PasteStrip pastes={pasted.pastes} error={pasted.error} onRemove={pasted.remove} onBack={id => { const t = pasted.take(id); if (t) { setInput(v => (v && !/\s$/.test(v) ? v + "\n" : v) + t); area.current?.focus(); } }} />
            {slash.chip}
            <textarea
              ref={area}
              data-testid="composer-input"
              value={input}
              style={{ minHeight: minH }}
              placeholder={running ? (ask ? "AI 在等你回答上面的问题：在卡片里选 / 填，或点跳过；这里输入的口令 / 补充会直接当回答发过去" : "运行中…回车排队，这一轮结束后自动发送；也可点右下角停止") : slash.hasPick ? "补充这次的具体指令，然后发送（Enter）" : "给 Agent 一个任务、输入 / 选动作或技能，也可拖入文件或粘贴图片（Enter 发送，Shift+Enter 换行）"}
              onChange={e => onType(e.target.value)}
              onPaste={e => {
                pasted.onPaste(e);
                if (!e.defaultPrevented) pics.onPaste(e);
              }}
              onKeyDown={e => {
                if (slash.onKeyDown(e)) return;
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  send();
                }
              }}
              rows={1}
            />
            <div className="composer-row">
              <ProviderPicker providers={state.providers} value={provider} onChange={store.setProvider} disabled={running} />
              <ModelPicker provider={provider} info={info} value={store.model} onChange={store.setModel} effort={store.effort} onEffortChange={store.setEffort} disabled={running} />
              <span className="spacer" />
              <button type="button" className="icon-btn" data-testid="attach-file" title="添加文件（插入路径）" onClick={() => void attach("file")} disabled={running}>
                <Icon name="file" size={17} />
              </button>
              <button type="button" className="icon-btn" data-testid="attach-folder" title="添加文件夹（插入路径）" onClick={() => void attach("folder")} disabled={running}>
                <Icon name="folder" size={17} />
              </button>
              {running ? (
                <button className="send stop" data-testid="stop" onClick={() => active && store.abort(active.id)} title="停止">
                  <Icon name="stop" size={16} />
                </button>
              ) : (
                <button className="send" data-testid="send" onClick={() => send()} disabled={(!slash.hasPick && !input.trim() && !pics.images.length && !pasted.pastes.length) || !!info?.problem} title="发送">
                  <Icon name="send" size={17} strokeWidth={2.2} />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

/** 对话列表与输入框拆开 memo：按键改 input 时不重渲染整段 Markdown / 步骤 */
const ChatTurns = memo(function ChatTurns({
  turns,
  show,
  onMore,
  ask,
  onAnswer,
  runKey,
  onRetry,
}: {
  turns: Turn[];
  show: number;
  onMore: () => void;
  ask?: AskRequest;
  onAnswer: (a: Array<{ id: string; picked: string[]; text?: string }> | null) => void;
  runKey?: string;
  onRetry?: () => void;
}) {
  const lastId = turns.at(-1)?.id;
  // 只挂最近 show 条（简化的窗口化）：对话很长时不用把上百条消息全挂在 DOM 里跟每次输入一起重排
  const hidden = Math.max(0, turns.length - show);
  const list = hidden ? turns.slice(-show) : turns;
  return (
    <>
      {hidden > 0 && (
        <button type="button" className="flow-more" data-testid="chat-more" onClick={onMore}>
          显示更早的 {Math.min(20, hidden)} 条（还有 {hidden} 条）
        </button>
      )}
      {list.map(t =>
        t.role === "user" ? (
          <UserMsg key={t.id} id={t.id} text={t.text} images={t.images} pastes={t.pastes} auto={t.auto} />
        ) : (
          <AssistantMsg key={t.id} t={t} onRetry={t.id === lastId ? onRetry : undefined} />
        ),
      )}
      {ask && <AskForm key={ask.id} req={ask} onSubmit={onAnswer} />}
      <ApprovalInline runKey={runKey} />
    </>
  );
});

export const UserMsg = memo(function UserMsg({ id, text, images, pastes, at, auto }: { id?: string; text: string; images?: string[]; pastes?: PasteRef[]; at?: number; auto?: boolean }) {
  return (
    <div className="cv-turn" {...(id ? { "data-turn": id } : {})}>
      <ConvoUser who={auto ? "系统" : "我"} tag={auto ? "自动补答" : undefined} at={at} images={images} pastes={pastes}>
        {text}
      </ConvoUser>
    </div>
  );
});

/** 助手消息（Flowship 式时间线）：头像 + 名字 + 状态；正文流式/终稿；过程收在「查看过程（N 步）」里 */
export const AssistantMsg = memo(function AssistantMsg({ t, onRunSql, onRetry }: { t: Turn; onRunSql?: (sql: string) => void; onRetry?: () => void }) {
  const view = useMemo(() => buildRunView(t.events, t.times?.length === t.events.length && t.startedAt ? [t.startedAt, ...t.times] : undefined), [t.events, t.times, t.startedAt]);
  const running = t.status === "running";
  const failed = t.status === "error" || t.status === "aborted";
  // 正文里已渲染「工作过程」的时间线（运行中无正文 / 失败有事件）时，页脚不再重复一个内容相同的「查看过程」把状态行夹在中间
  const transcriptShown = (running && !t.text) || (failed && t.events.length > 0);
  const times = t.times?.length === t.events.length ? t.times : undefined;
  const status =
    t.status === "running"
      ? { text: "运行中", tone: "run" as const }
      : t.status === "aborted"
        ? { text: "已中断", tone: "bad" as const }
        : t.status === "error"
          ? { text: "失败", tone: "bad" as const }
          : { text: ["已回复", view.totalMs ? fmtMs(view.totalMs) : "", view.tokens > 0 ? `${fmtTokens(view.tokens)} token` : ""].filter(Boolean).join(" · "), tone: "ok" as const };

  return (
    <div className="cv-turn" data-testid="msg-assistant" data-status={t.status}>
      <ConvoAi
        name={t.provider ?? "AI"}
        at={t.startedAt}
        status={status}
        footer={
          t.events.length ? (
            <div className="msg-a-foot">
              {!transcriptShown && <ProcessSteps events={t.events} times={times} startedAt={t.startedAt} running={running} />}
              {t.traceFile && (
                <a className="link" onClick={() => void api.openPath(t.traceFile!)}>
                  trace
                </a>
              )}
            </div>
          ) : undefined
        }
      >
        {/* 运行中：边生成边出字（说明 / 正文）；思考与工具调用收在下面的过程里，底部一行状态告诉用户在干什么 */}
        {running && !t.text && (
          <>
            <FlowTranscript events={t.events} times={times} startedAt={t.startedAt} running />
            <div className="activity">
              <FlowLive events={t.events} times={times} startedAt={t.startedAt} />
            </div>
          </>
        )}
        {failed && t.events.length > 0 && <FlowTranscript events={t.events} times={times} startedAt={t.startedAt} running={false} />}
        {t.text &&
          (failed ? (
            <RunFailure text={t.text} aborted={t.status === "aborted"} retries={t.retries} onRetry={onRetry} />
          ) : (
            <Markdown text={tidyReply(t.text)} onRunSql={onRunSql} />
          ))}
        {!!t.changes?.length && <ChangesCard runId={t.runId} changes={t.changes} />}
        {!!t.cleaned?.length && (
          <div className="cleaned-note" title={t.cleaned.join("\n")}>
            已自动清理本轮产生的 {t.cleaned.length} 个临时文件：{t.cleaned.slice(0, 6).join("、")}{t.cleaned.length > 6 ? " 等" : ""}
          </div>
        )}
      </ConvoAi>
    </div>
  );
});
