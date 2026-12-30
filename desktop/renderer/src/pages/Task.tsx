import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { AdvanceRequestDTO, AppState, GroupInboundDTO, McpServerDTO, RepoInfo, RepoSyncDTO, StartBranchDTO, WorkChatDTO, WorktreeDTO } from "../../../shared/api";
import { md, startOfDay } from "../../../shared/schedule";
import { api } from "../api";
import { BranchPicker } from "../components/BranchPicker";
import { Icon } from "../components/Icon";
import { Markdown } from "../components/Markdown";
import { ReportFrame } from "../components/ReportFrame";
import { textFileLink } from "../lib/fileLink";
import { tidyReply } from "../lib/flatMarkdown";
import { ModelPicker } from "../components/ModelPicker";
import { useSlashMenu } from "../components/SlashMenu";
import { ProviderPicker } from "../components/ProviderPicker";
import { FlowLive, FlowTranscript } from "../components/FlowRun";
import { ConvoAi, ConvoUser } from "../components/Convo";
import { AdvanceDialog, type AdvanceOptions } from "../components/AdvanceDialog";
import { CommitConfirmDialog, type CommitDraft } from "../components/CommitConfirmDialog";
import { SessionContext } from "../components/SessionContext";
import { JumpToBottom, TurnRail } from "../components/TurnRail";
import { StepFlow, type StepFlowItem } from "../components/StepFlow";

import { GroupDialog } from "../components/GroupDialog";
import { InfoDialog } from "../components/InfoDialog";
import { RunFailure } from "../components/RunLive";
import { AskForm } from "../components/AskCard";
import { ApprovalInline } from "../components/ApprovalModal";
import { useApprovals } from "../lib/approvals";
import { QueuedList } from "../components/QueuedList";
import { ImageStrip } from "../components/ImageStrip";
import { useImageAttach } from "../lib/useImageAttach";
import { PasteStrip } from "../components/PasteChips";
import { usePasteText } from "../lib/pasteText";
import { useAtBottom, useStickBottom } from "../lib/useStickBottom";
import { parseGroupTag } from "../../../../src/channels/group-task";
import { isRunning, type ChatStore, type StepRef, type Turn } from "../lib/chatStore";
import { blockedSteps, branchNote, composeStep, flowSteps, landingStepName, visibleSteps } from "../lib/actionSteps";
import { answerFirstExtra, approvalWaitExtra, asksQuestion, chatAnswer, chatStepIntent, hasProductEditIntent, isApprovalToApply, isPlainQuestion, isProductRevision, isPureProductReply, latestProductsFromTurns, productBody, productDisplayRound, productRevisionExtra, questionHoldExtra, resolveMentionedProduct, resolveProductRevision, stepKeyInfo, waitsForApproval } from "../lib/taskArtifacts";
import { isAutoTurnText } from "../lib/turnRail";
import { parseContinue } from "../../../../src/prompt/continue";
import { verifyAdvance } from "../lib/advance";
import { ChangesCard } from "../components/ChangesCard";
import { parseCfg } from "../lib/configEdit";
import { buildRunView, fmtMs, fmtTokens } from "../lib/steps";
import { flowHasSay, progressDigest } from "../lib/flow";
import { upstreamBlock } from "../lib/upstream";
import { bugFingerprint, bugListText, extractMrLinks, feishuBugHint, isolationNote, repoStatusText, taskDirs } from "../lib/taskDirs";
import { PROMPT_RULES_VERSION } from "../../../../src/prompt/agent-safety";
import { defaultWorkspaceMode, inRepoNote, isInRepo, isolatedDriftNote, toggleWorkspaceMode } from "../lib/workspaceMode";
import { docKind, PHASE_TEXT, taskPhase, taskUrl, type Task, type TaskPhase, type TaskStore } from "../lib/taskStore";

/** 流式事件每 100ms 刷一次：历史轮次的 buildRunView / stepKeyInfo 按 events / turn 身份缓存，已完成轮次不再每帧重算（events 大时解析 + JSON.stringify 很贵） */
const runViewCache = new WeakMap<Parameters<typeof buildRunView>[0], { times?: Parameters<typeof buildRunView>[1]; view: ReturnType<typeof buildRunView> }>();
function cachedRunView(events: Parameters<typeof buildRunView>[0], times?: Parameters<typeof buildRunView>[1]): ReturnType<typeof buildRunView> {
  const hit = runViewCache.get(events);
  if (hit && hit.times === times) return hit.view;
  const view = buildRunView(events, times);
  runViewCache.set(events, { times, view });
  return view;
}
const keyInfoCache = new WeakMap<Turn, string[]>();
function stepKeyLines(ai: Turn, step: Turn["step"]): string[] {
  const hit = keyInfoCache.get(ai);
  if (hit) return hit;
  const lines = stepKeyInfo(step, ai.text ?? "", JSON.stringify(ai.events ?? []));
  keyInfoCache.set(ai, lines);
  return lines;
}

export const SOURCE_TEXT: Record<Task["source"], string> = { feishu: "飞书项目", dingtalk: "钉钉待办", manual: "手动新建" };

/** 第一次打开任务时放进输入框的提示词（用户确认后再发送） */
export const taskPrompt = (t: Pick<Task, "source" | "itemId" | "title">) =>
  t.source === "manual"
    ? `我有一个任务「${t.title}」。我会把需求内容和相关材料发给你，请先帮我理清要做什么，再一起往下推进。`
    : t.source === "feishu"
      ? `我在飞书项目里有一个需求「${t.title}」（工作项 ID：${t.itemId}）。请先用 feishu_project_read 查看它的详情，再告诉我现在该怎么推进，需要我做什么。`
      : `我在钉钉里有一个待办「${t.title}」（任务 ID：${t.itemId}）。请先用 dingtalk_project_read 查看它的详情，再告诉我现在该怎么推进，需要我做什么。`;

const FLOW_DEFAULT = 420;
const FLOW_MIN = 300;
const FLOW_MAX = 760;

const PHASE_CLASS: Record<TaskPhase, string> = { todo: "warn", running: "run", waiting: "", broken: "bad", done: "ok" };

const short = (s: string, n: number) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n) + "…" : t;
};

function when(ms: number): string {
  const d = new Date(ms);
  const hasTime = d.getHours() !== 0 || d.getMinutes() !== 0;
  return hasTime ? `${md(ms)} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}` : md(ms);
}
function range(t: Task): string {
  const a = t.start ?? t.end;
  const b = t.end ?? t.start;
  if (a === undefined || b === undefined) return "未排期";
  return startOfDay(a) === startOfDay(b) ? when(b) : `${when(a)} ~ ${when(b)}`;
}

/** 发给 AI 的任务说明：需求、关联仓库、任务上下文 */
export function preamble(t: Task, repos: Array<{ name: string; path: string; status?: { branch?: string }; branches?: { base?: string; test?: string; integration?: string } }>, larkBound = false, bugsText = ""): string {
  const rs = t.repos.map(n => repos.find(r => r.name === n)).filter((r): r is NonNullable<typeof r> => !!r);
  const lines = [`【任务】${t.title}`, t.source === "manual" ? `来源：${SOURCE_TEXT.manual}（没有关联项目管理里的工作项）` : `来源：${SOURCE_TEXT[t.source]}，工作项 ID ${t.itemId}${t.node ? `，当前节点 ${t.node}` : ""}`];
  const link = taskUrl(t);
  if (link) lines.push(`需求链接：${link}`);
  if (t.prdUrl?.trim()) lines.push(`PRD 链接：${t.prdUrl.trim()}`);
  if (t.reqId?.trim()) lines.push(`需求编号（REQ-ID）：${t.reqId.trim()}`);
  // 命令直接给全：Agent 以前每次都先 --help 摸索一遍（6~10 次调用、大段输出），白白耗 token
  if (t.source === "feishu" && t.projectKey && /^[\w.-]+$/.test(t.projectKey) && /^\d+$/.test(t.itemId)) {
    const bugHint = feishuBugHint(t);
    lines.push(`读飞书的现成命令（直接用，不要先跑 --help）：\n- 工作项详情：meegle workitem get --project-key ${t.projectKey} --work-item-id ${t.itemId} --fields _all --page-size 200\n- 评论：meegle comment list --project-key ${t.projectKey} --work-item-id ${t.itemId}\n- 飞书文档：lark-cli docs +fetch --doc <文档链接> --doc-format markdown（文档很长时先加 --scope outline 看目录）${bugHint ? `\n${bugHint}` : ""}`);
  }
  // 宿主侧预查到的本需求关联 bug 清单（发送时拉、带缓存）：AI 第一轮就对着清单定位，不用自己摸索去查
  if (bugsText) lines.push(bugsText);
  if (rs.length)
    lines.push(
      `关联仓库（需要看代码 / 改代码时就用这些）：\n${rs.map(r => `- ${r.name}：${r.path}${r.status?.branch ? `（当前分支 ${r.status.branch}）` : ""}${r.branches?.base || r.branches?.test || r.branches?.integration ? `（分支配置：基线 ${r.branches.base ?? "未设"} · 测试 ${r.branches.test ?? "未设"} · 集成 ${r.branches.integration ?? "未设"}）` : ""}`).join("\n")}${
        rs.length > 1 ? `\n（任务关联了 ${rs.length} 个仓库：改代码前先逐个判断这次改动会不会牵动其它仓库——接口 / DTO 字段、枚举、调用方 / 消费方、配置；涉及的都要一起改，别只改一个；排查问题、搜索代码、核对「有没有 / 在不在」类结论时同样逐仓核对——主仓没搜到不能直接下「没有」的结论，全部仓库都查过再说，结论注明证据出自哪个仓库。）` : ""
      }`,
    );
  const iso = t.workspaceMode === "in-repo" ? "" : isolationNote(rs.filter(r => t.worktrees?.[r.name]?.path).map(r => ({ name: r.name, path: r.path, branch: r.status?.branch ?? t.worktrees?.[r.name]?.branch })));
  if (iso) lines.push(iso);
  if (t.context.trim()) lines.push(`任务上下文：\n${t.context.trim()}`);
  const docs = t.docs ?? [];
  if (docs.length) {
    lines.push(
      `任务上下文文档（链接和本机文件需要时自己去读）：\n${docs
        .map(d => {
          const c = d.content.trim();
          const k = docKind(c);
          return k === "text" ? `- ${d.title}：\n${c.length > 4000 ? c.slice(0, 4000) + "…（已截断）" : c}` : `- ${d.title}（${k === "url" ? "链接" : "本机路径"}）：${c}`;
        })
        .join("\n")}`,
    );
  }
  // 绑定了飞书需求群（手动绑定的 groupId 优先，没有就用项目默认群 chatId）：给现成的群操作命令（走 M-Harness 自己的机器人），Agent 不用先摸索 --help
  const gid = t.groupId ?? t.chatId;
  if (larkBound && gid && /^oc_[\w-]+$/.test(gid)) {
    const g = gid;
    const L = "lark-cli --profile m-harness";
    lines.push(
      `飞书需求群（群 ID ${g}）：群主在群里 @ 机器人说的话会进这个对话，你这一轮的回复会自动发回群里，不用再手动发。需要往群里同步本任务的进展、通知 / @某人交接，或查群里聊了什么时，直接用下面的命令发到本群，不用先把文案交给用户复制（都用 M-Harness 自己的机器人，别换 profile；直接用，不要先跑 --help）：\n- 往群里发消息：先把内容写进**系统临时目录**下的文件（Windows 如 $env:TEMP\\mh-msg.txt，不要写进仓库 / .mhtmp），再 ${L} im +messages-send --chat-id ${g} --as bot --text @$env:TEMP\\mh-msg.txt（或该文件的绝对路径），发完删掉。@人在文件里写成 <at user_id="ou_xxx">名字</at>，名字必须和群里显示名一字不差、多一个空格会原样显示整串标签（open_id 用下面两条命令查）；任务正常回复里不要手写这个标签，写 @显示名 由系统转真 @。不要把带 @ 的内容直接写在命令行 --text "..." 里：命令行会吞掉标签里的双引号，群里就会显示成一串 <at user_id=ou_xxx> 的原文、也不会真的 @ 到人；发完看群里是不是真 @ 了，不对就改用文件方式重发\n- 群里最近的消息 / 群里出现过的人（发过言的 + 被 @ 过的，带姓名和 open_id）：${L} im +chat-messages-list --chat-id ${g} --as user --order desc --page-size 50 --no-reactions --format json\n- 需求工作项的测试人员（姓名 + 邮箱）：meegle url decode --url <PRD 链接> 拿 simple_name / work_item_id，再 meegle workitem get --project-key <simple_name> --work-item-id <work_item_id> --format json 看 work_item_attribute.role_members 里 name 是 QA / 测试 / 测试人员的成员\n- 查部门 / 认测试（姓名 → open_id + department）：${L} contact +search-user --queries "张三,李四" --as user（department 含「质量保障 / 测试 / QA」的就是测试人员；重名会返回多条，要核对）\n- 只有邮箱、换不出 open_id 时发卡片：{"elements":[{"tag":"div","text":{"tag":"lark_md","content":"<at email=xxx@wukongsch.com></at> …"}}]} 写进临时文件 card.json，再 ${L} im +messages-send --chat-id ${g} --as bot --msg-type interactive --content @card.json\n- ❗机器人身份没有 im:chat.members:read 权限，别用 ${L} im +chat-members-list --as bot（一定报 99991672）\n- ❗往群里发消息只发用户明确要求发的：用户本轮只是让改代码（追问修订 / 自由对话）、没说提测也没说发群时，改完只把结果和 MR 链接写回对话与产物，不要自己往群里发通知、不要 @ 测试或任何人（实测在提测节点改代码后被模型自作主张把新 MR 发给了测试，用户没说要发）；只有用户明说「发群 / 通知测试 / @谁」或点「提测」推进完成时才按提测流程发。`,
    );
  }
  lines.push("回复里提到需求、文档、网页时，请用 Markdown 链接写成 [标题](完整网址)，界面里才能直接点开；只有标题没有网址的，请在后面补上网址。");
  return lines.join("\n");
}
/** 任务说明签名：变了就重发任务说明；末尾带规则版本号，守则改版后老会话也强制重发（带新规则） */
export const sigOf = (t: Task) => JSON.stringify([t.repos, t.groupId ?? "", t.chatId ?? "", t.reqId ?? "", t.context.trim(), (t.docs ?? []).map(d => [d.title, d.content]), ...(t.prdUrl?.trim() ? [t.prdUrl.trim()] : []), ...(Object.keys(taskDirs(t)).length ? [taskDirs(t)] : []), PROMPT_RULES_VERSION]);

/** 只读步骤（分析 / 方案 / CR / 上线检查）：直接用原仓读，不提前铺隔离工作区（懒建） */
const READ_ONLY_STEPS = new Set(["analysis", "plan", "review", "release"]);

/** 懒建完隔离工作区时，本轮 preamble 要把新工作区 / 分支当作任务已登记的（state 还没刷新） */
function taskForPreamble(t: Task, wt?: Record<string, { path: string; branch?: string }>): Task {
  if (!wt) return t;
  const merged = { ...(t.worktrees ?? {}) };
  for (const [k, v] of Object.entries(wt)) merged[k] = { path: v.path, ...(v.branch ? { branch: v.branch } : {}) };
  return { ...t, worktrees: merged };
}

/** 需求工作项 id（分支模板的 {storyId}）：飞书项目工作项 id 是 5 位以上数字；没有就用 reqId */
export function storyIdOf(t: Pick<Task, "itemId" | "reqId">): string | undefined {
  const id = (t.itemId ?? "").trim();
  if (/^\d{5,}$/.test(id)) return id;
  const req = (t.reqId ?? "").trim();
  return req ? req.replace(/[^\w.-]+/g, "-") : undefined;
}

/** 发送前预查的超时兜底：等太久就这轮先不带（清单下一轮缓存就热了；状态文本只是参考），不让消息迟迟不上屏 */
const timeoutNull = <T,>(p: Promise<T>, ms: number): Promise<T | null> => Promise.race([p, new Promise<null>(r => setTimeout(() => r(null), ms))]);

type Pop = "info" | "ctx" | "mcp" | "repo" | "group" | null;

export function TaskPage({
  state,
  task,
  chat,
  tasks,
  onBack,
  onChanged,
  groupWaiting = [],
}: {
  state: AppState;
  task: Task;
  /** 任务专用的对话存档（和普通对话分开） */
  chat: ChatStore;
  tasks: TaskStore;
  onBack: () => void;
  onChanged: () => void;
  /** 群里来的消息、这个任务还忙着没来得及处理的那几条（App 的群消息队列；只展示不能改，开始处理后自动消失） */
  groupWaiting?: GroupInboundDTO[];
  /** 当前是否可见（App 的 keepAlive 跳过隐藏期重渲染用，页内不用） */
  active?: boolean;
}) {
  const session = chat.sessions.find(s => s.id === task.sessionId) ?? null;
  const turns = session?.turns ?? [];
  const running = isRunning(session);
  const liveAsk = chat.asks.find(a => turns.some(t => t.id === a.runKey && t.status === "running"));
  const phase = taskPhase(task, session);
  const { provider } = chat;
  const info = state.providers.find(p => p.name === provider);

  // 确保对话区用的是这个任务的会话
  useEffect(() => {
    if (chat.activeId !== task.sessionId) chat.setActiveId(task.sessionId);
  }, [chat, task.sessionId]);

  // 轮次包装对象按 user/ai 身份复用：流式时 turns 数组每 100ms 是新的，但已完成轮次的 user/ai 对象没变，包装也别跟着变——否则下面对话列表每帧整列重建，上面的按身份缓存也命不中
  const roundCache = useRef(new Map<string, { user: Turn; ai?: Turn; round: { n: number; user: Turn; ai?: Turn } }>());
  const rounds = useMemo(() => {
    const out: Array<{ n: number; user: Turn; ai?: Turn }> = [];
    const cache = roundCache.current;
    const seen = new Set<string>();
    for (let i = 0; i < turns.length; i++) {
      if (turns[i].role !== "user") continue;
      const user = turns[i];
      const ai = turns[i + 1]?.role === "assistant" ? turns[i + 1] : undefined;
      seen.add(user.id);
      const hit = cache.get(user.id);
      if (hit && hit.user === user && hit.ai === ai && hit.round.n === out.length + 1) out.push(hit.round);
      else {
        const round = { n: out.length + 1, user, ai };
        cache.set(user.id, { user, ai, round });
        out.push(round);
      }
    }
    for (const k of cache.keys()) if (!seen.has(k)) cache.delete(k);
    return out;
  }, [turns]);
  // 提测交卷自动 @ 测试（宿主触发，不靠模型自觉）：ship 步完成、回复带 MR 链接、任务绑了群时，后端按工作项角色找测试负责人往群里发卡片；按回合防重（成功落任务字段，失败本会话内不连环重试）。只认点「提测」推进的那一轮（step 且非 revise）：在提测节点追问改代码产生的新 MR 不触发，用户没说发就不替他发给测试
  const testerFiring = useRef<string | null>(null);
  useEffect(() => {
    const last = [...rounds].reverse().find(r => r.user.step?.id === "ship" && !r.user.revise && r.ai?.status === "done" && r.ai.text);
    if (!last?.ai) return;
    const gid = task.groupId ?? task.chatId;
    if (!gid || !/^oc_[\w-]+$/.test(gid) || !task.projectKey || !/^\d+$/.test(task.itemId)) return;
    if (task.testerNotifiedTurn === last.user.id || testerFiring.current === last.user.id) return;
    const mrs = extractMrLinks(last.ai.text);
    if (!mrs.length) return;
    testerFiring.current = last.user.id;
    void api
      .notifyTesters({ projectKey: task.projectKey, itemId: task.itemId, chatId: gid, mrs })
      .then(r => {
        if (r.ok) tasks.update(task.id, { testerNotifiedTurn: last.user.id });
      })
      .catch(() => {});
  }, [rounds, task.id, task.groupId, task.chatId, task.projectKey, task.itemId, task.testerNotifiedTurn, tasks]);
  // 右侧「提问导航」（和对话页同一套）：每一问一根短线，悬停看摘要、点击跳过去；步骤轮显示「执行 / 继续」而不是整段提示词
  const railTurns = useMemo(() => {
    const out: Turn[] = [];
    for (const r of rounds) {
      const grp = parseGroupTag(r.user.text);
      let ask = short(grp ? grp.text : r.user.text, 80);
      if (r.user.step) {
        const prev = rounds[r.n - 2];
        const again = !!prev && prev.user.step?.id === r.user.step.id && prev.user.text === r.user.text && prev.ai?.status !== "done";
        ask = `${again ? "继续" : "执行"}「${r.user.step.name}」`;
      }
      out.push({ ...r.user, role: "user", text: ask });
      const a: Turn = r.ai ?? { id: `${r.user.id}-a`, role: "assistant", text: "", events: [] };
      out.push({ ...a, role: "assistant", text: r.ai?.text ?? "", status: r.ai?.status });
    }
    return out;
  }, [rounds]);
  // 产物按「步骤」分开放：业务分析、方案设计、进行开发……（自定义动作也一样）各一份，互不覆盖；
  // 同一步骤跑了多次，显示最新一次。推进动作、以及绑到该步的右侧追问，都会更新对应产物。
  // 同名的动作（比如内置「方案设计」和自己建的「方案设计」）算同一份产物：后跑的覆盖前面的，不另开标签
  const stepKey = (r: { user: Turn }) => r.user.step?.name ?? "";
  const stepTabs = useMemo(() => {
    const m = new Map<string, { key: string; label: string; round: (typeof rounds)[number]; count: number }>();
    for (const r of rounds) if (r.user.step) m.set(stepKey(r), { key: stepKey(r), label: r.user.step.name, round: r, count: (m.get(stepKey(r))?.count ?? 0) + 1 });
    return [...m.values()];
  }, [rounds]);
  const [sel, setSel] = useState<number | null>(null);
  const [tabKey, setTabKey] = useState<string | null>(null);
  const selRound = rounds.find(r => r.n === sel && r.user.step);
  // 进入任务默认停在流程当前节点（见 landingStepName：正在跑的 > 黄点当前步 > 最远已完成步 > 最近执行步）；
  // 一个动作都没跑过时，左边什么产物都没有
  const preferredKey = useMemo(
    () => landingStepName(flowSteps(parseCfg(state.configText)), rounds.map(r => ({ stepId: r.user.step?.id, stepName: r.user.step?.name, status: r.ai?.status }))),
    [rounds, state.configText],
  );
  const lastStep = [...rounds].reverse().find(r => r.user.step);
  const activeKey = selRound ? stepKey(selRound) : (tabKey ?? (preferredKey || (lastStep ? stepKey(lastStep) : "")));
  const cur = selRound ?? stepTabs.find(t => t.key === activeKey)?.round ?? lastStep;
  /** 左侧当前产物对应的步骤：右侧自由追问默认绑到它，改完同步覆盖左边 */
  const activeProductStep = cur?.user.step;
  // 发起新一轮时自动切到最新一轮
  const nRounds = rounds.length;
  useEffect(() => (setSel(null), setTabKey(null)), [nRounds, task.id]);
  // ───── 右侧事件流栏：宽度可拖动（记住上次的宽度，双击分隔条恢复默认），输入框高度可拖动 ─────
  const bodyRef = useRef<HTMLDivElement>(null);
  const [flowW, setFlowW] = useState(() => {
    const n = Number(localStorage.getItem("task.flowW"));
    return Number.isFinite(n) && n >= FLOW_MIN ? n : FLOW_DEFAULT;
  });
  const [taH, setTaH] = useState(() => {
    const n = Number(localStorage.getItem("task.inputH"));
    return Number.isFinite(n) && n >= 60 ? Math.min(n, 420) : 96;
  });
  const clampFlow = (w: number) => Math.max(FLOW_MIN, Math.min(w, Math.min(FLOW_MAX, (bodyRef.current?.clientWidth ?? 1200) - 360)));
  const drag = (onMove: (ev: MouseEvent) => void, onEnd: () => void, cursor: string) => {
    const prev = document.body.style.cursor;
    document.body.style.cursor = cursor;
    document.body.style.userSelect = "none";
    const up = () => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", up);
      document.body.style.cursor = prev;
      document.body.style.userSelect = "";
      onEnd();
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", up);
  };
  // 推拉：full = 右侧铺满（左侧产物区收起），hidden = 右侧收起（左侧铺满），normal = 回到拖动前的宽度
  const [flowMode, setFlowMode] = useState<"normal" | "full" | "hidden">("normal");
  const startFlowResize = (e: React.MouseEvent) => {
    if (flowMode !== "normal") return;
    e.preventDefault();
    const x0 = e.clientX;
    const w0 = flowW;
    let w = w0;
    drag(
      ev => setFlowW((w = clampFlow(w0 + (x0 - ev.clientX)))),
      () => localStorage.setItem("task.flowW", String(w)),
      "col-resize",
    );
  };
  const startInputResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const y0 = e.clientY;
    const h0 = taH;
    let h = h0;
    drag(
      ev => setTaH((h = Math.max(60, Math.min(420, h0 + (y0 - ev.clientY))))),
      () => localStorage.setItem("task.inputH", String(h)),
      "ns-resize",
    );
  };

  // ───── 仓库 / 改动 / MCP ─────
  const [repos, setRepos] = useState<RepoInfo[]>([]);
  const [diff, setDiff] = useState<{ added: number; deleted: number; files: number; base?: string } | null>(null);
  const [mcp, setMcp] = useState<McpServerDTO[] | null>(null);
  const reposKey = task.repos.join("|");
  // 这个任务在各仓库里的独立工作区：分支、改动、对话的工作目录都看这里，不看仓库原来的目录（那是你在 IDEA 里用的）
  // 原仓共用模式下改用登记的原仓目录（dirs 置空 → listRepos / 工作区回退到原仓路径）
  const inRepo = isInRepo(task);
  const dirs = inRepo ? {} : taskDirs(task);
  const dirsKey = JSON.stringify(dirs);
  const dirsRef = useRef(dirs);
  dirsRef.current = dirs;
  const inRepoRef = useRef(inRepo);
  inRepoRef.current = inRepo;
  const loadSeq = useRef(0);
  const loadRepos = useCallback(() => {
    // 连着读了几次时只认最后一次的结果，慢到的旧结果（比如还没带上新工作区目录的）不能盖掉新的
    const seq = ++loadSeq.current;
    const fresh = () => seq === loadSeq.current;
    void api.listRepos(dirsRef.current).then(r => fresh() && setRepos(r)).catch(() => fresh() && setRepos([]));
    // 隔离模式还没懒建工作区时不统计「改动」：否则会把用户原仓里自己的改动算成任务改动
    if (!inRepoRef.current && !Object.keys(dirsRef.current).length) setDiff(null);
    else void api.repoDiffStat(task.repos, dirsRef.current).then(d => fresh() && setDiff(d)).catch(() => fresh() && setDiff(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reposKey, dirsKey]);
  useEffect(loadRepos, [loadRepos, phase]);
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let n = 0;
    const tick = async () => {
      const s = await api.mcpStatus().catch(() => null);
      if (!alive) return;
      setMcp(s);
      if (s?.some(x => x.state === "connecting") && ++n < 10) timer = setTimeout(tick, 2500);
    };
    void tick();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, []);
  const mcpOn = (mcp ?? []).filter(s => s.state !== "disabled");
  const mcpReady = mcpOn.filter(s => s.state === "ready").length;

  const [pop, setPop] = useState<Pop>(null);
  // 任务页是常驻的（切到设置再回来不会重建）：设置里新增 / 修改了仓库、或打开关联仓库 / 基本信息时，重新读一遍仓库列表
  useEffect(() => {
    loadRef.current();
  }, [state.configText, pop === "repo" || pop === "info"]);
  // 数据目录（home）：CR 报告 HTML 落盘到 home/cr-reports/，仓库外，不进 git
  const [dataHome, setDataHome] = useState("");
  useEffect(() => {
    void api
      .dataDirGet()
      .then(v => setDataHome(v?.current ?? ""))
      .catch(() => {});
  }, []);
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!pop) return;
    const close = (e: MouseEvent) => !bar.current?.contains(e.target as Node) && setPop(null);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setPop(null);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [pop]);

  // ───── 需求群：自动读这个需求在飞书项目里对应的群 ─────
  const [grp, setGrp] = useState<WorkChatDTO | null>(null);
  const [grpBusy, setGrpBusy] = useState(false);
  const [grpOpen, setGrpOpen] = useState(false);
  /** 上下文看板：会话上下文从弹窗里移出来，直接在左侧区域展示（盖过产物区，再点一次切回）。任务文档清单已并进「基本信息」弹窗 */
  const [ctxBoard, setCtxBoard] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [advOpen, setAdvOpen] = useState(false);
  /** 页眉流程条点灰步打开推进弹窗时预选的那一步（点输入框旁的推进按钮时清空） */
  const [advStepId, setAdvStepId] = useState<string | null>(null);
  /** 已经连续自动推进了几步（用户自己发消息 / 点推进后清零） */
  const chainRef = useRef(0);
  // 推进任务里的「自定义」= 设置 → ACTIONS 里配的动作
  const steps = useMemo(() => visibleSteps(parseCfg(state.configText)), [state.configText]);
  const blocked = useMemo(() => blockedSteps(parseCfg(state.configText), task.repos), [state.configText, reposKey]);
  // 页眉流程条每步的状态：最新一轮为准——运行中黄转圈、完成绿✓、失败/中断红✕、没跑过灰序号；
  // 没在跑时，最近执行的那一步（且已完成）亮黄●表示流程走到这儿（失败那步保持红、不另亮黄）
  const stepFlowItems = useMemo<StepFlowItem[]>(() => {
    const slots = flowSteps(parseCfg(state.configText));
    const latestById = new Map<string, (typeof rounds)[number]>();
    const countById = new Map<string, number>();
    const lastIdxById = new Map<string, number>();
    // 在对话框输入框里打字续跑的那轮不带 step 标记（只有推进框 / 「继续」/ 重试按钮才带）：
    // 一步失败后、下一轮带步运行之前出现的无标记轮次，算作在续这一步——它跑完/跑起来，
    // 这步节点就不再是红的。系统补答、群记录轮、只给建议的 pendingStep 轮不算续跑。
    const attrBySlot = new Map<number, { round: (typeof rounds)[number]; idx: number; count: number }>();
    let attrSlot = -1;
    let attrFailed = false;
    let runningId: string | undefined;
    let lastExecutedId: string | undefined;
    for (let i = 0; i < rounds.length; i++) {
      const r = rounds[i];
      const sid = r.user.step?.id;
      if (sid) {
        latestById.set(sid, r);
        countById.set(sid, (countById.get(sid) ?? 0) + 1);
        lastIdxById.set(sid, i);
        lastExecutedId = sid;
        if (r.ai?.status === "running") runningId = sid;
        attrSlot = slots.findIndex(s => s.ids.includes(sid));
        attrFailed = r.ai?.status === "error" || r.ai?.status === "aborted";
        continue;
      }
      if (attrSlot < 0 || !attrFailed) continue;
      const attrSt = r.ai?.status;
      if (attrSt !== "done" && attrSt !== "running") continue;
      if (r.user.auto || isAutoTurnText(r.user.text) || r.user.pendingStep || parseGroupTag(r.user.text)) continue;
      const prev = attrBySlot.get(attrSlot);
      attrBySlot.set(attrSlot, { round: r, idx: i, count: (prev?.count ?? 0) + 1 });
      lastExecutedId = slots[attrSlot]!.id;
      if (attrSt === "running") runningId = slots[attrSlot]!.id;
    }
    // 一步一槽（flowSteps）：开了替换的自定义顶位只算自己的；对应同一步的其它跑法（含老配置同名自定义）
    // 合进那一步槽位，状态/次数按槽里最后一轮合算，不在末尾另起同名步骤
    const items: StepFlowItem[] = slots.map((d, slotIdx) => {
      let latest: (typeof rounds)[number] | undefined;
      let latestIdx = -1;
      let count = 0;
      for (const id of d.ids) {
        count += countById.get(id) ?? 0;
        const idx = lastIdxById.get(id);
        if (idx !== undefined && idx > latestIdx) {
          latestIdx = idx;
          latest = latestById.get(id);
        }
      }
      // 输入框续跑的轮比带步的最新轮更晚且成功/运行中：节点按它算（失败不再一直红）
      const attr = attrBySlot.get(slotIdx);
      if (attr) count += attr.count;
      const eff = attr && attr.idx > latestIdx ? attr.round : latest;
      const st = eff?.ai?.status;
      const state: StepFlowItem["state"] = !latest ? "todo" : st === "running" ? "running" : st === "done" ? (runningId || !d.ids.includes(lastExecutedId ?? "") ? "done" : "current") : "failed";
      return { id: d.id, name: d.name, state, count, on: d.names.includes(activeKey), blockedReason: blocked[d.id], pickName: latest?.user.step?.name ?? d.name };
    });
    // 终点节点「任务完成」：无条件追加在 flowSteps 之后——设置里加了独立自定义动作时它们排在前面，完成永远最后。
    // 它不是动作步骤（没有 stepId 轮次、也不进 landingStepName 的槽位计算），状态只看任务本身是否已完成。
    items.push({ id: "__done__", name: "任务完成", state: task.done ? "done" : "todo", count: 0, on: false, terminal: true });
    return items;
  }, [state.configText, rounds, activeKey, blocked, task.done]);
  /** chatId：指定要读的群（刚关联 / 刚创建时用）；null = 用飞书项目里的默认群；不传 = 任务上记着的群，没有就用默认 */
  const loadGroup = useCallback(
    async (chatId?: string | null) => {
      setGrpBusy(true);
      const id = chatId === undefined ? task.groupId : chatId ?? undefined;
      const r = await api.workItemChat({ projectKey: task.projectKey, wid: task.itemId, url: task.url, title: task.title, chatId: id }).catch((e): WorkChatDTO => ({ ok: false, error: e instanceof Error ? e.message : String(e) }));
      setGrp(r);
      // 项目默认群查到了就记在任务上（chatId）：同步给主进程的绑定认「手动 groupId 优先、没有就用默认群」——
      // 不落任务的话，界面上「需求群」绿点亮着、主进程却一直按未绑定答，群消息也进不了任务对话框
      if (r.ok && r.groupId && r.groupId !== task.chatId) tasks.update(task.id, { chatId: r.groupId });
      setGrpBusy(false);
      return r;
    },
    [task.projectKey, task.itemId, task.url, task.title, task.groupId, task.id, task.chatId],
  );
  useEffect(() => {
    if (task.source === "feishu" || task.groupId) void loadGroup();
  }, [task.source, loadGroup, task.groupId]);
  const bindGroup = async (ref: string): Promise<string | undefined> => {
    const r = await api.workItemChat({ projectKey: task.projectKey, wid: task.itemId, url: task.url, chatId: ref.trim() });
    if (!r.ok || !r.groupId) return r.error ?? "关联失败";
    tasks.update(task.id, { groupId: r.groupId });
    setGrp(r);
    return undefined;
  };
  const createGroup = async (): Promise<string | undefined> => {
    const r = await api.workItemChatCreate({ name: task.title, description: task.url ? `需求：${task.url}` : undefined });
    if (!r.ok || !r.groupId) return r.error ?? "建群失败";
    tasks.update(task.id, { groupId: r.groupId });
    setGrp(r);
    return undefined;
  };

  /** 刚关联的仓库：自动切到基线分支并拉最新代码；这里记着进度和结果 */
  const [syncing, setSyncing] = useState<Set<string>>(new Set());
  const [syncRes, setSyncRes] = useState<Record<string, RepoSyncDTO>>({});
  const loadRef = useRef(loadRepos);
  loadRef.current = loadRepos; // 同步结束时用最新的（带着新关联的仓库），别用发起时的旧闭包
  /**
   * 给这个任务在仓库里建独立工作区（git worktree）+ 自己的开发分支：基于基线分支最新代码，放在应用自己的数据目录里。
   * 不动仓库原来的目录——不切分支、不 stash、不 pull——所以你在 IDEA 里切分支不影响任务，任务之间也互不影响。
   */
  const syncRepo = async (name: string, adopt = false) => {
    setSyncing(s => new Set([...s, name]));
    const r = await api.taskWorktree(task.id, name, task.title, adopt, storyIdOf(task)).catch((e): WorktreeDTO => ({ name, ok: false, error: e instanceof Error ? e.message : String(e) }));
    if (r.ok && r.path) tasks.setWorktree(task.id, name, { path: r.path, ...(r.branch ? { branch: r.branch } : {}) });
    setSyncing(s => new Set([...s].filter(n => n !== name)));
    setSyncRes(m => ({
      ...m,
      [name]: { ok: r.ok, switched: false, pulled: false, ...(r.branch ? { branch: r.branch } : {}), ...(r.base ? { base: r.base } : {}), ...(r.skipped ? { skipped: r.skipped } : {}), ...(r.error ? { error: `没能建独立工作区，暂时直接用仓库目录：${r.error}` } : {}) },
    }));
    // 建好了：dirs 一变，上面的 effect 会自己重读；没建成才需要在这里读一次
    if (!(r.ok && r.path)) loadRef.current();
  };
  const setTaskRepos = (names: string[]) => {
    tasks.update(task.id, { repos: names });
  };
  /**
   * 手动切换这个任务的运行方式：全局开关只定新任务默认，已有任务（尤其已建了隔离工作区的）不受它影响，
   * 所以在页眉仓库行给个任务级切换——切到原仓共用后与 IDE 同一份代码（原仓当前分支），切回隔离继续用已建的工作区（不删）。
   * 运行中 / 工作区创建中不可切；隔离区还有未提交改动时切到原仓共用先提醒（改动留在工作区目录里）。
   */
  const switchWorkspaceMode = () => {
    if (running || syncing.size > 0) return;
    const next = toggleWorkspaceMode(task);
    if (next === "in-repo") {
      const dirty = repos.filter(r => task.repos.includes(r.name) && dirs[r.name] && r.status.changed > 0);
      if (dirty.length && !window.confirm(`隔离工作区还有未提交改动（${dirty.map(r => r.name).join("、")}），切到原仓共用后这些改动留在工作区目录里、原仓看不到。仍要切换吗？（工作区不会被删，切回来还能继续）`)) return;
    }
    tasks.update(task.id, { workspaceMode: next });
    loadRef.current();
  };
  // 新任务默认模式（设置里「新任务默认使用 worktree」关了 → 首次打开且还没有工作区的任务记为原仓共用；已有工作区的老任务保持隔离）
  useEffect(() => {
    if (task.workspaceMode) return;
    if (Object.keys(task.worktrees ?? {}).length) return;
    if (defaultWorkspaceMode(parseCfg(state.configText)) === "in-repo") tasks.update(task.id, { workspaceMode: "in-repo" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task.id, task.workspaceMode, state.configText]);
  /**
   * 隔离工作区懒建（参照 Flowship，但按需）：打开任务 / 只读步骤不提前铺工作区；
   * 第一次真要发消息或要改代码（build/dev/ship）时再建任务自己的 worktree + 任务分支。
   * 原仓共用模式永远不建。
   */
  const wtPending = useRef<Promise<Record<string, { path: string; branch?: string }>> | null>(null);
  const ensureWorktrees = async (): Promise<Record<string, { path: string; branch?: string }>> => {
    const have: Record<string, { path: string; branch?: string }> = {};
    for (const [k, v] of Object.entries(task.worktrees ?? {})) if (v.path) have[k] = { path: v.path, ...(v.branch ? { branch: v.branch } : {}) };
    if (inRepo) return have;
    if (task.repos.every(n => have[n])) return have;
    if (wtPending.current) return wtPending.current;
    const p = (async () => {
      for (const n of task.repos) {
        if (have[n]) continue;
        const res = await api.taskWorktree(task.id, n, task.title, true, storyIdOf(task)).catch((e): WorktreeDTO => ({ name: n, ok: false, error: e instanceof Error ? e.message : String(e) }));
        if (res.ok && res.path) {
          have[n] = { path: res.path, ...(res.branch ? { branch: res.branch } : {}) };
          tasks.setWorktree(task.id, n, have[n]);
        } else {
          setSyncRes(m => ({ ...m, [n]: { ok: false, switched: false, pulled: false, ...(res.error ? { error: `没能建独立工作区，暂时直接用仓库目录：${res.error}` } : {}) } }));
        }
      }
      loadRef.current();
      return have;
    })();
    wtPending.current = p;
    try {
      return await p;
    } finally {
      wtPending.current = null;
    }
  };
  // 对话的工作区跟着第一个关联仓库走（有独立工作区就是它）；正在建工作区的先不动，免得 AI 先在仓库原目录里开工
  const wsWant = task.repos.map(n => repos.find(r => r.name === n)).find(r => r && r.path && r.status.exists && !syncing.has(r.name))?.path;
  useEffect(() => {
    if (wsWant && session && session.workspace !== wsWant) chat.setSessionWorkspace(task.sessionId, wsWant);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wsWant, session?.workspace, task.sessionId]);

  // ───── 输入 ─────
  const [input, setInput] = useState(() => (turns.length === 0 ? taskPrompt(task) : ""));
  const area = useRef<HTMLTextAreaElement>(null);
  // 打字卡顿探针：记录一次按键的「渲染+布局」与首帧耗时，慢了就记到数据目录 perf.log（下次卡了直接看数值定位）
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
      if (ms > 16 || raf > 40) void api.perfLog("task-input", Math.round(ms), { raf: Math.round(raf), rounds: rounds.length, chars: input.length }).catch(() => {});
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [input]);
  // 输入 / 弹出动作、技能、MCP 菜单（和对话页同一个）
  const slashActions = useMemo(() => ((parseCfg(state.configText)?.actions ?? []) as Array<{ id: string; name: string; prompt: string; hidden?: boolean; skill?: string; output?: string }>).filter(a => !a.hidden), [state.configText]);
  const slash = useSlashMenu({ input, setInput, area, actions: slashActions });
  // 输入框自动长高改由 CSS field-sizing: content（styles.css）；不再每敲一个字 height=auto 再读 scrollHeight 强制整页重排
  const pics = useImageAttach();
  const pasted = usePasteText();
  /**
   * 发消息前的准备工作：
   * - 隔离工作区（默认）：第一次真要用时再懒建 worktree，并核对任务分支——被切走就自动切回；切不回去附「分支提醒」；
   * - 原仓共用：不切分支，只把当前分支 / 未提交改动写进上下文（跟随原仓当前分支，跟 IDE 同一份）。
   * 返回 note（附在消息后）、ws（这一轮的工作目录）、wt（隔记工作区映射，用来重拼 preamble）。
   */
  const prepareWorkspace = async (ensure: boolean): Promise<{ note: string; ws?: string; wt?: Record<string, { path: string; branch?: string }> }> => {
    if (inRepo) {
      // 逐仓并行查（原来串行await：多仓时每仓一次 git 调用组，消息要等几秒才上屏）
      const rows = (
        await Promise.all(
          task.repos.map(async n => {
            const d = repos.find(r => r.name === n)?.path;
            if (!d) return null;
            const bi = await api.branchInfo(d).catch(() => null);
            if (!bi?.isRepo) return null;
            return { name: n, dir: d, ...(bi.current ? { branch: bi.current } : {}), ...(bi.dirty ? { dirty: true } : {}) };
          }),
        )
      ).filter((r): r is { name: string; dir: string; branch?: string; dirty?: boolean } => !!r);
      return { note: inRepoNote(rows), ...(rows[0]?.dir ? { ws: rows[0].dir } : {}) };
    }
    // 只读步骤（ensure=false）：不建 worktree；已有工作区就校对分支，没有就用原仓读
    let wt: Record<string, { path: string; branch?: string }> = {};
    if (ensure) wt = await ensureWorktrees();
    else for (const [k, v] of Object.entries(task.worktrees ?? {})) if (v.path) wt[k] = { path: v.path, ...(v.branch ? { branch: v.branch } : {}) };
    // 逐仓并行校分支（原来串行await：多仓时消息迟迟不上屏）
    const bads = await Promise.all(
      task.repos.map(async n => {
        const w = wt[n];
        if (!w?.path || !w.branch) return null; // 只读仓（detached）没有任务分支，跳过
        const r = await api.ensureTaskBranch(w.path, w.branch).catch((e: any) => ({ ok: false, error: String(e?.message ?? e) }) as { ok: boolean; current?: string; error?: string });
        return r.ok ? null : `${n}（${w.path}）任务分支是 ${w.branch}，当前在 ${r.current ?? "未知"}（${r.error ?? "没自动切回"}）`;
      }),
    );
    const bad = bads.filter((b): b is string => !!b);
    const firstEll = task.repos.map(n => wt[n]?.path).find((x): x is string => !!x);
    // 还没建隔离工作区（只读步骤懒建前）：这一轮直接读原仓目录
    const first = firstEll ?? task.repos.map(n => repos.find(r => r.name === n)?.path).find((x): x is string => !!x);
    const hasWt = Object.keys(wt).length > 0;
    return { note: isolatedDriftNote(bad), ...(first ? { ws: first } : {}), ...(hasWt ? { wt } : {}) };
  };
  const send = (override?: string, o?: { fresh?: boolean; step?: StepRef; extra?: string; revise?: boolean; rework?: boolean; resume?: boolean; pendingStep?: StepRef; question?: string; /** 只读步骤：先用原仓读，不懒建隔离工作区 */ readOnly?: boolean }) => {
    const imgs = override === undefined ? pics.images : [];
    const pst = override === undefined ? pasted.pastes : [];
    const raw = override ?? input;
    const resolved = override === undefined ? slash.resolve(raw) : { text: raw };
    const slashAction = resolved.action;
    let text = resolved.text.trim() || (pst.length ? "请看粘贴的文本。" : imgs.length ? "请看附图。" : "");
    if (!text) return;
    if (override === undefined) {
      setInput("");
      slash.clear();
      pics.clear();
      pasted.clear();
      chainRef.current = 0;
      advRef.current = null; // 用户中途发了新消息：之前登记的自动推进作废
      setAdvNote("");
    }
    // 用户只说「继续」：接上最近一次失败 / 中断的那一步（带 step + 收紧预算），别当成新闲聊从头开
    const contOnly = override === undefined && !o?.step && !slashAction ? parseContinue(text) : undefined;
    const contStep =
      contOnly &&
      [...rounds]
        .reverse()
        .find(r => r.ai && (r.ai.status === "aborted" || r.ai.status === "error") && r.user.step)?.user.step;
    // 推进 / 斜杠动作 / 续跑已带 step；右侧 / 点名步骤的改稿绑产物（revise）同步左侧，闲聊 / 纯提问不影响产物
    const products = latestProductsFromTurns(
      rounds.flatMap(r => [
        { role: "user" as const, text: r.user.text, ...(r.user.step ? { step: r.user.step } : {}) },
        { role: "assistant" as const, text: r.ai?.text ?? "", ...(r.ai?.status ? { status: r.ai.status } : {}) },
      ]),
    );
    // 斜杠动作时 text 已拼上模板，先确认/提问只看用户写的补充原文（raw），模板里的问句不算
    const userText = slashAction ? raw : text;
    const mentioned = resolveMentionedProduct(userText, products);
    const lastPendingStep = rounds.at(-1)?.user.pendingStep;
    const approvalPendingStep = isApprovalToApply(userText) ? lastPendingStep : undefined;
    const approvalProduct = approvalPendingStep ? products.find(p => p.name === approvalPendingStep.name) : undefined;
    const waitApproval = override === undefined && !o?.step && waitsForApproval(userText);
    const questionHold = override === undefined && !o?.step && !contStep && !waitApproval && asksQuestion(userText) && (!!activeProductStep || !!mentioned || (!!slashAction && (hasProductEditIntent(userText) || isPlainQuestion(userText))));
    // 先确认/带问句改稿这轮不跑步骤：斜杠只发补充原文，不发拼好的模板
    if ((waitApproval || questionHold) && slashAction) text = raw.trim();
    const namedRev = override === undefined && !o?.step && !slashAction && !contStep && !waitApproval && !questionHold ? (approvalProduct ?? resolveProductRevision(text, products)) : undefined;
    const revise =
      o?.revise ??
      (!!namedRev ||
        (!!approvalPendingStep && override === undefined && !o?.step && !slashAction && !contStep && !waitApproval && !questionHold) ||
        (override === undefined && !!activeProductStep && !o?.step && !slashAction && !contStep && !waitApproval && !questionHold && isProductRevision(text, activeProductStep.name)));
    const step =
      waitApproval || questionHold
        ? undefined
        : (o?.step ??
          slashAction ??
          contStep ??
          (namedRev ? { id: namedRev.id, name: namedRev.name } : undefined) ??
          (approvalPendingStep ? approvalPendingStep : undefined) ??
          (revise ? activeProductStep : undefined));
    const holdStepRef = waitApproval || questionHold ? (activeProductStep ?? (mentioned ? { id: mentioned.id, name: mentioned.name } : undefined) ?? contStep ?? slashAction ?? undefined) : undefined;
    const prevDone =
      step
        ? [...rounds].reverse().find(r => r.user.step?.name === step.name && r.ai?.status === "done" && r.ai.text)
        : undefined;
    let extra = o?.extra;
    if (!extra && revise && step) {
      extra = productRevisionExtra(step.name, productBody(prevDone?.ai?.text));
    }
    if (!extra && waitApproval) {
      extra = approvalWaitExtra(holdStepRef?.name);
    }
    if (!extra && questionHold) {
      extra = questionHoldExtra(holdStepRef?.name);
    }
    // 斜杠 / 续跑再跑同一步：带上已有产物 + 速度约束（推进对话框走 o.extra，这里补齐）
    if (!extra && !revise && step && prevDone?.ai?.text) {
      extra = [
        `【这一步已有的产物】「${step.name}」之前已经产出过一份（见下）。这次是在它的基础上修改：保留仍然正确、已经确认的内容，只改需要变的地方；`,
        "最后仍然输出一份完整的最新产物（它会覆盖原来那份，不会另存一份）。",
        "【速度】已有结论不要重新查；禁止大范围搜代码 / 反复读同一批文件。最多再补查少数几个确缺的点，然后立刻写完整产物。",
        answerFirstExtra(),
        "---",
        productBody(prevDone.ai.text).length > 20000 ? productBody(prevDone.ai.text).slice(0, 20000) + "\n…（已截断）" : productBody(prevDone.ai.text),
        "---",
      ].join("\n");
    }
    // 这一步已有产物（推进重做 / 斜杠再跑 / 续跑）：标记 rework（提示模型别整仓重探；工具调用不再限次数）
    const hadPrev = !!step && !revise && !!prevDone;
    const opts = {
      ...(o ?? {}),
      ...(step ? { step } : {}),
      ...(revise ? { revise: true } : {}),
      ...(extra ? { extra } : {}),
      ...(holdStepRef ? { pendingStep: holdStepRef } : {}),
      ...(slashAction ? { question: userText } : {}),
      ...(o?.rework || (revise && !!extra) || hadPrev || !!contOnly ? { rework: true } : {}),
      ...(o?.resume || !!contOnly ? { resume: true } : {}),
    };
    const { extra: runExtra, readOnly: readOnlyStep, ...sendOpts } = opts as typeof opts & { readOnly?: boolean };
    // 对话框里直接打「提测 / 联调」（纯文字明确指令、当前空闲、还没绑步骤）：走推进那条路——composeStep 模板 + 应用内提交确认 + 合流/MR 规范。不走的话自由对话里 Agent 临场拼提交和 MR，不符合规范会直接失败（群消息早有这条绑步骤的路，对话框这条漏了）；带图/带粘贴文本、问句讨论不劫持，仍走普通对话
    const intentStep = !running && !step && !slashAction && override === undefined && !imgs.length && !pst.length ? chatStepIntent(userText) : undefined;
    if (intentStep && task.repos.length) {
      const def = [...steps.builtins, ...steps.custom].find(a => a.id === intentStep);
      if (def) {
        void advance(composeStep(def, text, stepVars), { fresh: false, stepId: def.id, instruction: text });
        return;
      }
    }
    // AI 还在运行：先排队，这一轮结束后自动发
    // 一律带上这个任务自己的对话 id：不依赖「当前打开的是哪个对话」，切换任务时不会发到别人的对话里
    if (running && liveAsk && liveAsk.questions.length === 1 && !imgs.length && !pst.length) {
      // AI 在等回答、只有一个问题：直接当回答发过去（很多人习惯直接在输入框里回）
      const q = liveAsk.questions[0];
      void chat.answerAsk(liveAsk.id, [{ id: q.id, picked: [], text }]);
      tasks.update(task.id, { ctxSent: sigOf(task) });
      return;
    }
    // 先上屏：消息立刻出现在对话框，不等下面的准备工作（逐仓校分支、查 bug 清单、多仓状态串起来能拖几秒）；准备完再开跑，准备失败把这条落成失败
    const appended = running ? undefined : chat.appendTurn(text, { ...sendOpts, sid: task.sessionId, ...(imgs.length ? { images: imgs } : {}), ...(pst.length ? { pastes: pst } : {}) });
    const sendNow = (input: string, ws?: string, wt?: Record<string, { path: string; branch?: string }>, roots?: string[]) => {
      const runOpts = {
        ...sendOpts,
        sid: task.sessionId,
        ...(ws ? { workspace: ws } : {}),
        // 任务的关联仓库有几个就绑几个可写根（主根是第一个仓的目录，其余仓的工作区/原仓目录一并放行）
        ...(roots?.length ? { workspaceRoots: roots } : {}),
        ...(imgs.length ? { images: imgs } : {}),
        ...(pst.length ? { pastes: pst } : {}),
      };
      if (running) chat.enqueue(text, onChanged, input, imgs, sendOpts.step, pst, task.sessionId, !!sendOpts.revise, !!sendOpts.rework, sendOpts.pendingStep);
      else {
        const ctx = appended ?? chat.appendTurn(text, runOpts);
        if (ctx) void chat.runTurn(ctx, text, onChanged, input, runOpts);
        else chat.enqueue(text, onChanged, input, imgs, sendOpts.step, pst, task.sessionId, !!sendOpts.revise, !!sendOpts.rework, sendOpts.pendingStep);
      }
      // 盖章要把刚懒建好的工作区算进去（和 preamble 用的是同一个 taskForPreamble）：否则下一轮签名突然多了工作区目录，会误判成任务说明变了、把整份说明重发一遍
      tasks.update(task.id, { ctxSent: sigOf(taskForPreamble(task, wt)) });
    };
    // 本需求关联的 bug 清单和准备工作并行先发出去（后端 5 分钟缓存；冷查要等飞书接口，下面等它时带超时）
    const bugP = task.source === "feishu" && task.projectKey ? api.taskBugs({ projectKey: task.projectKey, title: task.title }).catch(() => null) : Promise.resolve(null);
    // 准备超时兜底（60 秒）：校分支 / 建工作区都是 git 调用，慢起来没有上限——超时就用已有的工作区先开跑并注明跳过了校对，别让这条永远停在「准备中」
    const prepFallback = (): { note: string; ws?: string; wt?: Record<string, { path: string; branch?: string }> } => {
      const wt: Record<string, { path: string; branch?: string }> = {};
      for (const [k, v] of Object.entries(task.worktrees ?? {})) if (v.path) wt[k] = { path: v.path, ...(v.branch ? { branch: v.branch } : {}) };
      const first = Object.values(wt)[0]?.path ?? task.repos.map(n => repos.find(r => r.name === n)?.path).find((x): x is string => !!x);
      return { note: "发送前准备超时（60 秒）：跳过分支校对先开跑；隔离工作区若还没建好，这轮用原仓目录", ...(first ? { ws: first } : {}), ...(Object.keys(wt).length ? { wt } : {}) };
    };
    // 先（可能懒建工作区、校回任务分支 / 原仓取当前分支），再拼 preamble（隔记工作区的路径/分支要在里面）再发
    void (async () => {
      try {
      const prep = (await timeoutNull(prepareWorkspace(!readOnlyStep), 60_000)) ?? prepFallback();
      // 分支配置（设置里登记的基线/测试/集成）贴到仓库行上：提测合并时不用再猜分支名
      const cfgRepos = (parseCfg(state.configText)?.repos ?? {}) as Record<string, { branches?: { base?: string; test?: string; integration?: string } }>;
      const preReposBase = prep.wt
        ? task.repos
            .map(n => {
              const w = prep.wt![n];
              if (w) return { name: n, path: w.path, ...(w.branch ? { status: { branch: w.branch } } : {}) };
              return repos.find(x => x.name === n);
            })
            .filter((r): r is NonNullable<typeof r> => !!r)
        : repos;
      const preRepos = preReposBase.map(r => ({ ...r, branches: cfgRepos[r.name]?.branches }));
      // 本轮刚懒建出新工作区时也要重发任务说明：用“合并新工作区之后”的任务算签名，和已盖章的比——对不上就重发，说明里才带各仓隔离工作区路径。
      // 旧逻辑在准备工作区之前就算好签名、盖章却把新工作区算进去：新仓工作区建好那一轮恰好不重发，之后签名已对齐就永远不再发，AI 上下文里只剩第一个仓的工作区。
      // 本需求关联的 bug 清单宿主侧预查（带 5 分钟缓存）：清单变了（新提进来 / 关掉了）同样重发任务说明，第一轮就带最新清单
      const bugList = await timeoutNull(bugP, 2000);
      const bugFp = bugList?.ok ? bugFingerprint(bugList.items) : undefined;
      if (bugFp !== undefined && task.bugFp !== bugFp) tasks.update(task.id, { bugFp });
      const needNow = turns.length === 0 || task.ctxSent !== sigOf(taskForPreamble(task, prep.wt)) || !!sendOpts.fresh || (bugFp !== undefined && task.bugFp !== bugFp);
      const base = needNow ? `${preamble(taskForPreamble(task, prep.wt), preRepos, state.larkBound, bugList?.ok ? bugListText(bugList.items) : "")}\n\n${text}` : undefined;
      // extra：只发给 AI、不存进对话记录的附加内容（比如这一步已有的产物）
      const runInput = runExtra ? `${base ?? text}\n\n${runExtra}` : base;
      // 多仓现状宿主预查：状态每轮都可能变，不进任务说明（免得为它重发整份），每轮拼在本轮输入尾部——模型第一眼就知道其它仓还有没有未提交的活
      const repoDirs = Object.fromEntries(preRepos.filter(r => r?.path).map(r => [r!.name, r!.path!]));
      const repoStat = task.repos.length > 1 && Object.keys(repoDirs).length ? await timeoutNull(api.repoStatusMulti(repoDirs).catch(() => null), 1500) : null;
      const repoText = repoStat ? repoStatusText(repoStat) : "";
      const withNote = [runInput ?? text, prep.note, repoText].filter(Boolean).join("\n\n");
      const roots = prep.wt
        ? Object.values(prep.wt).map(w => w.path).filter(Boolean)
        : inRepo
          ? task.repos.map(n => repos.find(r => r.name === n)?.path).filter((p): p is string => !!p)
          : undefined;
      sendNow(withNote, prep.ws, prep.wt, roots);
      } catch (e) {
        if (appended) chat.failAppended(appended, `发送准备失败：${e instanceof Error ? e.message : String(e)}`);
      }
    })();
  };
  // 联调 / 提测开始前：「先把未提交的改动提交掉」——工作区有改动时弹框确认，应用自己 commit，不靠 AI 弹卡片
  const [commitAsk, setCommitAsk] = useState<{
    stepName: string;
    text: string;
    opts: { fresh?: boolean; step?: StepRef; extra?: string; revise?: boolean; rework?: boolean; resume?: boolean; pendingStep?: StepRef; question?: string };
    repos: CommitDraft[];
    busy?: boolean;
    error?: string;
  } | null>(null);
  const commitAndContinue = async (items: Array<{ dir: string; message: string; files: string[] }>) => {
    const cur = commitAsk;
    if (!cur) return;
    setCommitAsk({ ...cur, busy: true, error: undefined });
    const rs: Array<{ dir: string; ok: boolean; hash?: string; error?: string }> = await api.repoCommitPending(items).catch(e => items.map(i => ({ dir: i.dir, ok: false, error: e instanceof Error ? e.message : String(e) })));
    const nameOf = (dir: string) => cur.repos.find(r => r.dir === dir)?.name ?? dir;
    const bad = rs.filter(r => !r.ok);
    if (bad.length) {
      setCommitAsk({ ...cur, busy: false, error: `提交失败：${bad.map(b => `${nameOf(b.dir)}：${b.error ?? "未知错误"}`).join("；")}` });
      return;
    }
    loadRef.current();
    // 用户在弹框里一仓都没勾（全是想排除的文件）时应用什么都没提交：不贴「已提交」标记，
    // 让这一步自己的提示词按情况 B/F 处理剩下工作区改动；勾了的仓才贴标记、让它别再问一次提交
    const note = rs.length
      ? [
          `【应用内已提交】${cur.stepName}开始前，应用已把工作区里未提交的改动提交掉（文件清单和提交说明已让用户确认过）：`,
          ...rs.map((r, i) => `- ${nameOf(r.dir)}：${r.hash ?? "(无 hash)"}，${items[i]?.files.length ?? 0} 个文件`),
          "这一步不用再问提交、不要再 commit，直接从推分支 / 建 MR / 合流开始。",
        ].join("\n")
      : "";
    const next = cur;
    setCommitAsk(null);
    send(note ? `${next.text}\n\n${note}` : next.text, next.opts);
  };
  /** 推进到下一步。「进行开发」先基于基线分支把开发分支（feature-需求名称-日期）建好、切过去，再让 AI 开工 */
  const advance = async (text: string, o: AdvanceOptions) => {
    // 记下这一轮是哪一步：左边的产物按步骤分开放，点了方案设计，业务分析的产物也还在
    const stepDef = o.stepId ? [...steps.builtins, ...steps.custom].find(a => a.id === o.stepId) : undefined;
    // 弹框里补的指令说了先给建议、确认后再写：这轮不跑步骤，只答建议，记下步骤等下一轮拍板
    const instruction = o.instruction?.trim() ?? "";
    if (instruction && waitsForApproval(instruction)) {
      return send(instruction, { fresh: o.fresh, extra: approvalWaitExtra(stepDef?.name), ...(stepDef ? { pendingStep: { id: stepDef.id, name: stepDef.name } } : {}) });
    }
    // 弹框里补的指令只是提问（「这个字段目前这样加是最优方案了吧？」）：只回答、不重跑整步、不重写产物，步骤记下等下一轮
    if (instruction && isPlainQuestion(instruction)) {
      return send(instruction, { fresh: o.fresh, extra: questionHoldExtra(stepDef?.name), ...(stepDef ? { pendingStep: { id: stepDef.id, name: stepDef.name } } : {}) });
    }
    // 这一步之前已经有产物：让 AI 在它的基础上修改，最后仍交一份完整的最新产物，覆盖原来的，不另起一份
    const prevDone = stepDef ? [...rounds].reverse().find(r => r.user.step?.name === stepDef.name && r.ai?.status === "done" && r.ai.text) : undefined;
    const extra = prevDone?.ai?.text
      ? [
          `【这一步已有的产物】「${stepDef!.name}」之前已经产出过一份（见下）。这次是在它的基础上修改：保留仍然正确、已经确认的内容，只改需要变的地方；`,
          "最后仍然输出一份完整的最新产物（它会覆盖原来那份，不会另存一份）。",
          "【速度】已有结论不要重新查；禁止大范围搜代码 / 反复读同一批文件。最多再补查少数几个确缺的点，然后立刻写完整产物。",
          "---",
          productBody(prevDone.ai.text).length > 20000 ? productBody(prevDone.ai.text).slice(0, 20000) + "\n…（已截断）" : productBody(prevDone.ai.text),
          "---",
        ].join("\n")
      : undefined;
    const up = o.stepId && stepDef ? upstreamBlock(rounds, o.stepId, stepDef.name) : undefined;
    // 内置和自定义的步骤都带上：这一步的最后一条回复就是左边的产物，不能只是「已写入飞书」+ 链接
    const deliver = stepDef
      ? o.stepId === "review"
        ? `【产物要求】代码CR 的完整结果写成提示词第 6 步说的 HTML 报告文件，左边「产物」栏会内嵌展示那个文件。最后一条回复只按第 6 步的三行格式（结论一句 + 报告链接 + 逐仓计数），不要粘贴报告全文；本条与一般产物要求冲突时以 CR 提示词第 6 步为准。`
        : `【产物要求】这一步的最后一条回复会原样显示在左边「产物」里给用户审阅。即使你同时把内容写进了飞书文档 / 知识库 / 别的地方，最后一条回复仍然必须是完整的「${stepDef.name}」正文（和写进去的内容一致），不要只回复「已写入…」加链接和几条要点；链接最多在开头用一行带过。`
      : undefined;
    const extraAll = [up, extra, deliver, answerFirstExtra()].filter(Boolean).join("\n\n") || undefined;
    const opts = { fresh: o.fresh, ...(extraAll ? { extra: extraAll } : {}), ...(o.stepId && stepDef ? { step: { id: o.stepId, name: stepDef.name } } : {}), ...(prevDone ? { rework: true } : {}), ...(instruction ? { question: instruction } : {}), ...(o.stepId && READ_ONLY_STEPS.has(o.stepId) ? { readOnly: true } : {}) };
    // 只读步骤（分析 / 方案 / CR / 上线检查）直接用原仓读，不提前铺隔离工作区；要动代码的步骤（开发 / 联调 / 提测）才懒建 worktree + 任务分支
    let stepDirs: Record<string, string> = { ...dirs };
    if (!inRepo && o.stepId && !READ_ONLY_STEPS.has(o.stepId) && task.repos.length) {
      // 建工作区整体兜底 60 秒：超时先用已有的工作区目录往下走（这一步真正的准备在 send() 里还会再校对一遍），别卡在点完「推进」没下文
      let wt = await timeoutNull(ensureWorktrees(), 60_000);
      if (!wt) {
        wt = {};
        for (const [k, v] of Object.entries(task.worktrees ?? {})) if (v.path) wt[k] = { path: v.path, ...(v.branch ? { branch: v.branch } : {}) };
      }
      stepDirs = Object.fromEntries(Object.entries(wt).map(([k, v]) => [k, v.path]));
    }
    // 联调 / 提测：工作区还有未提交改动 → 先在应用里弹框确认提交（列出文件 + 提交说明，可改），
    // 确认后应用自己 commit，再启动这一步（推分支 / 合流 / 建 MR）。取消则什么都不做。
    if ((o.stepId === "dev" || o.stepId === "ship") && task.repos.length) {
      // 有独立工作区用工作区目录，没有（原仓共用）就用登记的原仓目录
      const pendingDirs: Record<string, string> = {};
      for (const n of task.repos) {
        const d = stepDirs[n] ?? repos.find(r => r.name === n)?.path;
        if (d) pendingDirs[n] = d;
      }
      const pending = await api.repoPendingChanges(pendingDirs).catch(() => []);
      const dirty = pending.filter(p => p.files.length > 0);
      if (dirty.length) {
        setCommitAsk({
          stepName: stepDef?.name ?? (o.stepId === "dev" ? "联调" : "提测"),
          text,
          opts,
          repos: dirty.map(p => ({
            name: p.name,
            dir: p.dir,
            ...(p.branch ? { branch: p.branch } : {}),
            files: p.files,
            message: `feat: ${task.title}`,
          })),
        });
        return;
      }
    }
    // 原仓共用：不建新分支（不动用户原仓的分支）；直接发，用 prepareWorkspace 附上当前分支 / 未提交改动
    if (inRepo || o.stepId !== "build" || !task.repos.length) return send(text, opts);
    const rs = await api.repoStartBranch(task.repos, task.title, stepDirs, storyIdOf(task)).catch((e): StartBranchDTO[] => [{ name: task.repos[0], ok: false, error: e instanceof Error ? e.message : String(e) }]);
    loadRef.current();
    const note = branchNote(rs);
    send(note ? `${text}\n\n${note}` : text, opts);
  };
  // 运行方式默认在任务创建时定（isolated 默认 / 设置「新任务默认使用 worktree」关了是 in-repo），已有任务可在页眉仓库行手动切换（switchWorkspaceMode）
  // ───── 自动推进：用户说了「做完直接提测」这类话，Agent 用 advance_next 登记，本轮正常结束后按原话核对再自动开下一步 ─────
  const advRef = useRef<AdvanceRequestDTO | null>(null);
  const turnsRef = useRef(turns);
  turnsRef.current = turns;
  const [advNote, setAdvNote] = useState("");
  useEffect(() => api.onRunAdvance(m => { if (turnsRef.current.some(t => t.id === m.runKey)) advRef.current = m; }), []);
  useEffect(() => {
    const m = advRef.current;
    if (!m || running) return;
    advRef.current = null;
    // 失败 / 中断：作废，不往下推
    if (turnsRef.current.find(t => t.id === m.runKey)?.status !== "done") return;
    const all = [...steps.builtins, ...steps.custom];
    const step = all.find(a => a.id === m.action);
    const v = verifyAdvance({
      action: m.action,
      userWords: m.userWords,
      // 推进按钮套出来的模板带 step 且无 revise；用户自己打的字（含绑产物的追问）都算授权原话
      userTexts: turnsRef.current.filter(t => t.role === "user" && (!t.step || t.revise)).map(t => t.text),
      stepIds: all.map(a => a.id),
      blocked,
      chain: chainRef.current,
    });
    if (!v.ok || !step) {
      setAdvNote(`AI 想自动进入「${step?.name ?? m.action}」，但${v.ok ? "找不到这一步" : v.reason}，请你手动点「推进」。`);
      return;
    }
    setAdvNote("");
    chainRef.current += 1;
    void advance(composeStep(step, m.instruction, stepVars), { fresh: false, stepId: step.id, instruction: m.instruction });
  }, [running]);
  /** 失败 / 超时 / 中断后「继续」：沿用刚才的问题（同一步骤），并把上次已经读过、搜过、做过的事带上，新开的 Agent 接着做 */
  const lastRound = rounds.at(-1);
  const retry = (r: (typeof rounds)[number]) => {
    if (running || !r.ai) return;
    const why = short((r.ai.text ?? "").split("\n")[0] || "没有跑完", 60);
    const digest = progressDigest(r.ai.events, r.ai.times?.length === r.ai.events.length ? r.ai.times : undefined);
    const note = [
      `【续跑】上一次运行没有跑完（${why}）。上面是同一个问题，请接着做，不要从头开始。`,
      "下面是上次已经做过的事：已读过的文件不要重复读，直接用你记得的结论往下做，只补读还缺的部分。",
      "如果这一步内容很多、一个人做不完，先把要查的点拆成几个互相独立的小问题，用 researcher 子代理同时去查，都回来以后再汇总写产物。",
      "",
      digest || "（上次没有留下可用的进度，只能重新开始，但请更快地定位，不要整仓遍历。）",
    ].join("\n");
    const up = r.user.step ? upstreamBlock(rounds, r.user.step.id, r.user.step.name) : undefined;
    // 追问同步产物：续跑时仍带上左侧已有正文，避免只续工具过程却丢了完整产物要求
    const revExtra = r.user.revise && r.user.step
      ? productRevisionExtra(
          r.user.step.name,
          productBody([...rounds].reverse().find(x => x.user.step?.name === r.user.step!.name && x.ai?.status === "done" && x.ai.text)?.ai?.text),
        )
      : undefined;
    void (async () => {
      const bugList = task.source === "feishu" && task.projectKey ? await api.taskBugs({ projectKey: task.projectKey, title: task.title }).catch(() => null) : null;
      const cfgReposR = (parseCfg(state.configText)?.repos ?? {}) as Record<string, { branches?: { base?: string; test?: string; integration?: string } }>;
      const reposB = repos.map(x => ({ ...x, branches: cfgReposR[x.name]?.branches }));
      const repoDirsR = Object.fromEntries(reposB.filter(x => x.path).map(x => [x.name, x.path]));
      const repoStatR = task.repos.length > 1 && Object.keys(repoDirsR).length ? await api.repoStatusMulti(repoDirsR).catch(() => null) : null;
      const body = [preamble(task, reposB, state.larkBound, bugList?.ok ? bugListText(bugList.items) : ""), r.user.text, up, revExtra, note, repoStatR ? repoStatusText(repoStatR) : ""].filter(Boolean).join("\n\n");
      void chat.send(r.user.text, onChanged, body, {
        sid: task.sessionId,
        resume: true,
        rework: true, // 已有产物上的续跑（工具调用不限次数）
        ...(r.user.images?.length ? { images: r.user.images } : {}),
        ...(r.user.pastes?.length ? { pastes: r.user.pastes } : {}),
        ...(r.user.step ? { step: r.user.step } : {}),
        ...(r.user.revise ? { revise: true } : {}),
      });
      tasks.update(task.id, { ctxSent: sigOf(task), ...(bugList?.ok ? { bugFp: bugFingerprint(bugList.items) } : {}) });
    })();
  };
  const attach = async (kind: "file" | "folder") => {
    const p = kind === "file" ? await api.pickFile("选择要引用的文件") : await api.pickFolder("选择要引用的文件夹");
    if (p) setInput(v => (v && !/\s$/.test(v) ? v + " " : v) + (/\s/.test(p) ? `"${p}"` : p) + " ");
    area.current?.focus();
  };

  const flow = useRef<HTMLDivElement>(null);
  const last = turns.at(-1);
  const approvals = useApprovals();
  // 只有停在底部才跟着往下滚；用户往上翻历史时不再被拽回底部。切换任务 / 发新消息才强制回底部
  useStickBottom(flow, { follow: [last?.events.length, last?.status, chat.asks.length, approvals.list.length], force: `${task.id}|${turns.length}` });
  const atBottom = useAtBottom(flow, [last?.events.length, last?.status, turns.length]);

  const view = useMemo(() => (cur?.ai ? cachedRunView(cur.ai.events, cur.ai.times?.length === cur.ai.events.length ? cur.ai.times : undefined) : null), [cur?.ai?.events, cur?.ai?.times]);
  // 追问 / 重跑还在跑或失败时，左边继续显示上一次成功的产物，避免整栏空白
  const shown = useMemo(() => productDisplayRound(cur, rounds), [cur, rounds]);
  const updating = !!(cur && shown && cur !== shown && cur.ai?.status === "running");
  const picked = task.repos.map(n => repos.find(r => r.name === n) ?? ({ name: n, path: "", status: { exists: false, changed: 0, ahead: 0, behind: 0 } } as RepoInfo));
  const crStamp = useMemo(() => {
    const d = new Date();
    const p = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  }, [task.id]);
  const crReportPath = dataHome ? `${dataHome.replace(/[\\/]+$/, "")}/cr-reports/cr-${task.id}-${crStamp}.html` : "";
  const stepVars = {
    taskTitle: task.title,
    taskId: task.id,
    repoPath: picked.find(r => r.path)?.path ?? "未关联仓库",
    crReportPath: crReportPath || "（未获取到数据目录）",
    crReportUrl: crReportPath ? `file:///${encodeURI(crReportPath.replace(/\\/g, "/"))}` : "",
  };
  const free = repos.filter(r => !task.repos.includes(r.name));

  // 右侧「对话」整列 memo 起来：输入框每敲一个字本页都会重渲染，历史一多，老的轮次（步骤行 / Markdown / 工具）没必要跟着重算
  const retryRef = useRef(retry);
  retryRef.current = retry;
  const answerAskRef = useRef(chat.answerAsk);
  answerAskRef.current = chat.answerAsk;
  // 对话列表只挂最近这么多轮（Flowship 用虚拟列表；我们做简化版）：历史多了全挂在 DOM 里，
  // 每次打字都会整页重排（实测 112 轮 / 6 万节点时 10ms+/键），只挂最近 15 轮、要看更早的点一下再加
  const [showRounds, setShowRounds] = useState(15);
  const hiddenRounds = Math.max(0, rounds.length - showRounds);
  // 提问导航点到还没加载出来的早期轮次：先把列表展开到包含它，再滚过去
  const revealTurn = useCallback(
    (id: string) => {
      const idx = rounds.findIndex(r => r.user.id === id);
      if (idx < 0) return;
      setShowRounds(n => Math.max(n, rounds.length - idx + 2));
      const jump = () => flow.current?.querySelector<HTMLElement>(`[data-turn="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "start", behavior: "smooth" });
      requestAnimationFrame(() => requestAnimationFrame(jump));
    },
    [rounds],
  );
  const visibleRounds = useMemo(() => (hiddenRounds ? rounds.slice(-showRounds) : rounds), [rounds, hiddenRounds, showRounds]);
  const roundsView = useMemo(
    () =>
      visibleRounds.map(r => {
        const v = r.ai ? cachedRunView(r.ai.events, r.ai.times?.length === r.ai.events.length ? r.ai.times : undefined) : null;
        const st = r.ai?.status;
        const grp = parseGroupTag(r.user.text); // 飞书群里 @ 机器人问的：标出是谁问的
        const autoTurn = !!r.user.auto || isAutoTurnText(r.user.text); // 系统自动补答：不挂用户名（旧版存下来的按原句认）
        return (
          <div key={r.n} className="flow-round" data-testid="flow-round" data-turn={r.user.id}>
            <ConvoUser
              who={grp ? `群 · ${grp.who}` : autoTurn ? "系统" : "我"}
              at={r.ai?.startedAt}
              tag={autoTurn ? "自动补答" : r.user.step ? r.user.step.name : undefined}
              title={r.user.step ? "点一下，左边产物区看这一轮的结果" : undefined}
              onClick={r.user.step ? () => (setSel(r.n), setTabKey(null)) : undefined}
              images={r.user.images}
              pastes={r.user.pastes}
            >
              {r.user.step && !r.user.revise
                ? (() => {
                    // 推进动作发出去的是一大段提示词，事件流里不贴原文，只写做什么；上一轮没跑完又原样发一次的就是「继续」
                    const prev = rounds[r.n - 2];
                    const again = !!prev && prev.user.step?.id === r.user.step!.id && prev.user.text === r.user.text && prev.ai?.status !== "done";
                    return `${again ? "继续" : "执行"}「${r.user.step!.name}」`;
                  })()
                : short(grp ? grp.text : r.user.text, 160)}
            </ConvoUser>
            {r.ai && (
              <ConvoAi
                name={r.ai.provider ?? v?.provider ?? provider}
                status={
                  st === "running"
                    ? { text: "运行中", tone: "run" as const }
                    : st === "done"
                      ? {
                          text: `#${r.n} ${r.user.step ? "已完成，产出已更新" : "已回复"}${v?.totalMs ? ` · ${fmtMs(v.totalMs)}` : ""}${r.ai.tokens ? ` · ${fmtTokens(r.ai.tokens)} tokens` : ""}`,
                          tone: "ok" as const,
                        }
                      : { text: st === "aborted" ? "已中断" : "失败", tone: "bad" as const }
                }
              >
                <div className="flow-proc" data-testid="flow-proc">
                  <FlowTranscript events={r.ai.events} times={r.ai.times?.length === r.ai.events.length ? r.ai.times : undefined} startedAt={r.ai.startedAt} running={st === "running"} brief={!!r.user.step} />
                  {/* 追问里带了提问：回答必须留在对话里。产物仍同步左侧，但不拿整份方案把回答盖掉 */}
                  {(r.user.revise || r.user.step) && st === "done" && chatAnswer(r.user.question ?? (r.user.step ? "" : r.user.text), r.ai.text ?? "") && (
                    <div className="ft-say" data-testid="flow-revise-answer">
                      <Markdown text={tidyReply(chatAnswer(r.user.question ?? (r.user.step ? "" : r.user.text), r.ai.text ?? ""))} />
                    </div>
                  )}
                  {/* 联调/提测的关键结果（MR 链接、部署环境）每次都在对话里露出来，不随产物全文收进左侧 */}
                  {r.user.step && st === "done" && stepKeyLines(r.ai, r.user.step).length > 0 && (
                    <div className="step-key-info" data-testid="flow-step-key-info">
                      <b>{r.user.step.name}结果</b>
                      {stepKeyLines(r.ai, r.user.step).map((line, i) => (
                        <Markdown key={i} text={tidyReply(line)} />
                      ))}
                    </div>
                  )}
                  {/* 步骤轮（方案设计 / 进行开发…）：正文就是这一步的产物、已同步到左侧产物栏，对话里不再全贴一遍（长文把事件流淹了），只给一行提示；点它回左侧看这份产物（右侧铺满/看板开着时顺带切回来） */}
                  {r.user.step && st === "done" && r.ai.text?.trim() && (
                    <div className="step-summary-note" data-testid="flow-step-product">
                      「{r.user.step.name}」写好了，放在左侧了，
                      <a
                        className="link"
                        onClick={() => {
                          setCtxBoard(false);
                          setFlowMode("normal");
                          setSel(r.n);
                          setTabKey(null);
                        }}
                      >
                        看全文 →
                      </a>
                      {/* CR 等交付物：对话里直接给 HTML 报告链接（点开系统浏览器，打印/存 PDF）；产物栏内嵌同一份报告 */}
                      {(() => {
                        const u = textFileLink(r.ai.text);
                        if (!u) return null;
                        const line = (r.ai.text ?? "").split("\n").find(l => l.includes(u)) ?? `[打开报告](${u})`;
                        return (
                          <span className="step-cr-link">
                            <Markdown text={tidyReply(line)} />
                          </span>
                        );
                      })()}
                    </div>
                  )}
                  {/* 自由对话（无 step）：事件流若仍没有主文，用落盘 text 兜底。追问同步产物走 brief，正文在左侧，这里不重复贴。
                      先确认/带问句拦下的轮（记了 pendingStep）若模型照样吐纯产物全文，也不整段贴进对话（回答应在同一条回复开头先答，见 answerFirstExtra） */}
                  {!r.user.step && st === "done" && r.ai.text?.trim() && !flowHasSay(r.ai.events) && !(r.user.pendingStep && isPureProductReply(r.ai.text)) && (
                    <div className="ft-say" data-testid="flow-say-fallback">
                      <Markdown text={tidyReply(r.ai.text)} />
                    </div>
                  )}
                  {!!r.ai.changes?.length && <ChangesCard runId={r.ai.runId} changes={r.ai.changes} />}
                  {!!r.ai.cleaned?.length && (
                    <div className="cleaned-note" title={r.ai.cleaned.join("\n")}>
                      已自动清理本轮产生的 {r.ai.cleaned.length} 个临时文件：{r.ai.cleaned.slice(0, 6).join("、")}{r.ai.cleaned.length > 6 ? " 等" : ""}
                    </div>
                  )}
                  {(st === "error" || st === "aborted") && <RunFailure text={r.ai.text ?? ""} aborted={st === "aborted"} retries={r.ai.retries} onRetry={!running && r.n === lastRound?.n ? () => retryRef.current(r) : undefined} />}
                </div>
                {st === "running" && (
                  <div className="activity">
                    <FlowLive events={r.ai.events} times={r.ai.times?.length === r.ai.events.length ? r.ai.times : undefined} startedAt={r.ai.startedAt} />
                  </div>
                )}
                {st === "running" &&
                  (() => {
                    // AI 要问的问题统一在这里（右侧对话区）作答，左边产物区不再显示
                    const ask = chat.asks.find(a => a.runKey === r.ai!.id);
                    return ask ? <AskForm key={ask.id} req={ask} onSubmit={a => void answerAskRef.current(ask.id, a)} /> : null;
                  })()}
                {st === "running" && <ApprovalInline runKey={r.ai.id} />}
              </ConvoAi>
            )}
          </div>
        );
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [visibleRounds, provider, running, chat.asks, lastRound?.n],
  );
  // 左侧产物 Markdown 也在输入时不重算（产物往往很长）
  const shownMd = useMemo(() => (shown?.ai?.text ? tidyReply(productBody(shown.ai.text)) : ""), [shown?.ai?.text]);
  // 这轮回复带本地 HTML 交付物链接（CR 报告）：产物栏内嵌展示报告本身，对话里留链接
  const shownCrUrl = useMemo(() => textFileLink(shown?.ai?.text), [shown?.ai?.text]);

  return (
    <section className="task" data-testid="task-page" data-phase={phase}>
      <header className="task-head">
        <button className="btn sm ghost" data-testid="task-back" onClick={onBack}>
          <Icon name="back" size={14} /> 返回
        </button>
        <span className="task-sep">/</span>
        <h1 className="task-title" data-testid="task-title" title={task.title}>
          {task.title}
        </h1>
        <span className={`chip ${task.suspended && !task.done ? "warn" : PHASE_CLASS[phase]}`} data-testid="task-phase">
          {phase === "running" && !task.suspended && <span className="spinner" />}
          {task.suspended && !task.done ? "挂起" : PHASE_TEXT[phase]}
        </span>
        <span className="chip">{SOURCE_TEXT[task.source]}</span>
        <span className="spacer" />
        {/* 页眉不再放动作按钮：挂起/恢复在侧边栏任务条目上，完成/重新打开是流程条末尾的「任务完成」终点节点，删除任务用侧边栏条目上的删除按钮 */}
      </header>

      <StepFlow
        items={stepFlowItems}
        onPick={it => {
          setSel(null);
          setTabKey(it.pickName ?? it.name);
        }}
        onTodo={it => {
          setAdvStepId(blocked[it.id] ? null : it.id);
          setAdvOpen(true);
        }}
        onFinish={() => tasks.update(task.id, { done: !task.done })}
      />

      <div className="task-bar" ref={bar}>
        <div className="task-repos" data-testid="task-repos">
          {picked.map(r => (
            <span key={r.name} className={`repo-chip${r.status.exists ? "" : " gone"}`} data-testid="task-repo" data-isolated={dirs[r.name] ? "1" : undefined} title={dirs[r.name] ? `这个任务的独立工作区：${r.path}` : r.path}>
              <Icon name="repo" size={13} />
              <b>{r.name}</b>
              {syncing.has(r.name) ? (
                <em className="syncing" data-testid="task-repo-syncing">
                  <span className="spinner" /> 创建独立工作区…
                </em>
              ) : (
                r.status.exists && r.status.branch && (dirs[r.name] || inRepo) && <BranchPicker dir={r.path} disabled={running} compact down initial={r.status.branch} refreshKey={`${r.status.branch}:${r.status.changed}`} onSwitched={b => { const wt = task.worktrees?.[r.name]; if (wt && !inRepo) tasks.setWorktree(task.id, r.name, { ...wt, branch: b }); loadRef.current(); }} />
              )}
              {r.status.changed > 0 && <i className="dirty" title={`${r.status.changed} 个文件有改动`} />}
              {(dirs[r.name] || inRepo) && r.status.exists && (
                <>
                  <button
                    className="repo-ide"
                    data-testid="task-repo-ide"
                    title={`用设置里的「代码跳转 IDE」打开这个任务的工作区（已在分支 ${r.status.branch ?? ""} 上）。不要在原来的仓库窗口里切这个分支——Git 同时只允许一个目录停在同一分支上，原窗口会提示「打开工作树」；点这里直接打开任务自己的目录即可。`}
                    onClick={() =>
                      void api.openInIde(r.path).then(x => {
                        if (!x.ok) window.alert(x.error ?? "打开失败");
                      })
                    }
                  >
                    IDE
                  </button>
                  <button className="repo-open" data-testid="task-repo-open" title={`在资源管理器中显示：${r.path}`} onClick={() => void api.openPath(r.path)}>
                    <Icon name="folder" size={12} />
                  </button>
                </>
              )}
              {!inRepo && r.status.exists && !dirs[r.name] && !syncing.has(r.name) && syncRes[r.name]?.ok === false && (
                <button className="repo-iso" data-testid="task-repo-isolate" title={`没能自动建独立工作区（${syncRes[r.name]?.error ?? "未知原因"}）。点这里重试`} onClick={() => void syncRepo(r.name, true)}>
                  重试独立
                </button>
              )}
              <button aria-label="取消关联" onClick={() => setTaskRepos(task.repos.filter(n => n !== r.name))}>
                <Icon name="x" size={11} />
              </button>
            </span>
          ))}
          {task.repos.length > 0 && (
            <button
              className="repo-add"
              data-testid="task-mode-toggle"
              disabled={running || syncing.size > 0}
              title={inRepo ? "当前：原仓共用——直接在原仓库当前分支运行，和 IDE 打开的是同一份。点这里切回隔离工作区（任务自己的目录 + 开发分支）。" : "当前：隔离工作区——任务在自己的目录 + 开发分支上改动，不影响原仓。点这里切到原仓共用（和 IDE 同一份代码、当前分支）。"}
              onClick={switchWorkspaceMode}
            >
              {inRepo ? "原仓共用" : "隔离工作区"}
            </button>
          )}
          <div className="pop-wrap">
            <button className={`repo-add ${pop === "repo" ? "on" : ""}`} data-testid="task-repo-add" onClick={() => setPop(pop === "repo" ? null : "repo")}>
              <Icon name="plus" size={12} /> 关联仓库
            </button>
            {pop === "repo" && (
              <div className="pop" data-testid="pop-repo">
                {free.length === 0 && <div className="pop-empty">{repos.length ? "已全部关联" : "设置里还没有登记代码仓库"}</div>}
                {free.map(r => (
                  <button key={r.name} className="pop-item" data-testid="pop-repo-item" onClick={() => (setTaskRepos([...task.repos, r.name]), setPop(null))}>
                    <b>{r.name}</b>
                    <em data-testid="pop-repo-base" title={r.base ? `关联后会基于基线分支 ${r.base} 给这个任务单独建工作区和分支，不会动你现在目录里的分支和改动` : undefined}>
                      {r.status.exists ? (r.base ? `基线 ${r.base}` : r.status.branch ?? "") : "目录不存在"}
                    </em>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* 同步成功不再提示（分支名就在标签上）；只有出错、或者暂存了你的未提交改动（要告诉你去哪恢复）才显示 */}
        {picked.some(r => syncRes[r.name] && (syncRes[r.name].error || syncRes[r.name].stashed || syncRes[r.name].skipped)) && (
          <div className="repo-notes" data-testid="task-repo-notes">
            {picked.map(r => {
              const s = syncRes[r.name];
              if (!s || !(s.error || s.stashed || s.skipped)) return null;
              const text = s.error ? `${r.name}：${s.error}` : `${r.name}：${s.skipped ?? `已暂存 ${s.stashed} 个未提交文件（git stash）`}`;
              return (
                <span key={r.name} className={`repo-note ${s.error ? "bad" : "warn"}`}>
                  <span className="repo-note-text" title={text}>
                    {text}
                  </span>
                  <button
                    className="repo-note-x"
                    data-testid="repo-note-close"
                    title="关闭这条提示"
                    aria-label="关闭这条提示"
                    onClick={() => setSyncRes(m => Object.fromEntries(Object.entries(m).filter(([k]) => k !== r.name)))}
                  >
                    ×
                  </button>
                </span>
              );
            })}
          </div>
        )}

        <div className="task-acts">
          <button className={`act-chip ${infoOpen ? "on" : ""}`} data-testid="task-info-btn" onClick={() => setInfoOpen(true)}>
            <Icon name="info" size={13} /> 基本信息
          </button>
          <button className={`act-chip ${ctxBoard ? "on" : ""}`} data-testid="task-ctx-board-btn" onClick={() => setCtxBoard(b => !b)} title="这段任务对话的上下文构成、token、耗时和时间线（来自「上下文洞察」插件），在左侧区域展示">
            <Icon name="list" size={13} /> 上下文看板
          </button>
          <div className="pop-wrap">
            <button className={`act-chip ${pop === "mcp" ? "on" : ""}`} data-testid="task-mcp-btn" onClick={() => setPop(pop === "mcp" ? null : "mcp")}>
              <Icon name="plug" size={13} /> MCP{" "}
              <span className="num" data-testid="task-mcp-num">
                {mcp ? `${mcpReady}/${mcpOn.length}` : "–"}
              </span>
            </button>
            {pop === "mcp" && (
              <div className="pop wide" data-testid="pop-mcp">
                <div className="pop-title">MCP 服务</div>
                {!mcpOn.length && <div className="pop-empty">没有启用的 MCP 服务，可以在 设置 → MCP 里添加</div>}
                {mcpOn.map(s => (
                  <div key={s.name} className="pop-row">
                    <span className={`dot ${s.state}`} />
                    <b>{s.name}</b>
                    <em>{s.state === "ready" ? `${s.tools.filter(t => t.enabled).length} 个工具` : s.state === "error" ? s.error ?? "连接失败" : "连接中…"}</em>
                  </div>
                ))}
              </div>
            )}
          </div>
          <span className="act-chip static" data-testid="task-diff" title={diff ? `${diff.files} 个文件有改动（${diff.base ? `相对基线分支 ${diff.base}，含已提交的` : "未提交的改动，相对 HEAD"}）` : "关联仓库后统计改动"}>
            <Icon name="edit" size={13} /> 改动
            {diff && diff.files > 0 ? (
              <>
                <b className="add">+{diff.added}</b>
                <b className="del">−{diff.deleted}</b>
              </>
            ) : (
              <span className="num">0</span>
            )}
          </span>
          <button className="act-chip" data-testid="task-folder" onClick={() => void api.taskFolder(task.id, true)}>
            <Icon name="folder" size={13} /> 任务文件夹
          </button>
          {(task.source === "feishu" || task.groupId) && (
            <button className={`act-chip ${grpOpen ? "on" : ""}`} data-testid="task-group-btn" onClick={() => setGrpOpen(true)} title={grp?.groupId ? `需求群：${grp.name ?? grp.groupId}` : "需求对应的飞书群"}>
              <Icon name="chat" size={13} /> 需求群
              {grpBusy && !grp ? <span className="num">…</span> : grp?.groupId ? <span className="dot ready" /> : null}
            </button>
          )}
        </div>
      </div>

      {advOpen && <AdvanceDialog builtins={steps.builtins} actions={steps.custom} blocked={blocked} hasHistory={turns.length > 0} initialStepId={advStepId} agent={<><ProviderPicker providers={state.providers} value={provider} onChange={chat.setProvider} disabled={running} /><ModelPicker provider={provider} info={info} value={chat.model} onChange={chat.setModel} effort={chat.effort} onEffortChange={chat.setEffort} disabled={running} /></>} vars={stepVars} onClose={() => {
        setAdvOpen(false);
        setAdvStepId(null);
      }} onAdvance={(t, o) => { chainRef.current = 0; setAdvNote(""); void advance(t, o); }} />}
      {commitAsk && (
        <CommitConfirmDialog
          stepName={commitAsk.stepName}
          repos={commitAsk.repos}
          busy={commitAsk.busy}
          {...(commitAsk.error ? { error: commitAsk.error } : {})}
          onCancel={() => !commitAsk.busy && setCommitAsk(null)}
          onConfirm={items => void commitAndContinue(items)}
        />
      )}
      {infoOpen && <InfoDialog task={task} repos={repos} sourceText={SOURCE_TEXT[task.source]} schedule={range(task)} onClose={() => setInfoOpen(false)} onSave={patch => tasks.update(task.id, patch)} onRepos={setTaskRepos} />}
      {grpOpen && (
        <GroupDialog
          task={task}
          grp={grp}
          busy={grpBusy}
          onClose={() => setGrpOpen(false)}
          onReload={() => void loadGroup()}
          onBind={bindGroup}
          onCreate={createGroup}
          onUnbind={() => (tasks.update(task.id, { groupId: undefined }), void loadGroup(null))}
          onReply={r => tasks.update(task.id, { groupReply: r })}
        />
      )}

      <div className="task-body" ref={bodyRef} data-flow={flowMode} data-testid="task-body" style={{ ["--flow-w" as string]: `${flowW}px` }}>
        <div className="task-main">
          {ctxBoard ? (
            <>
              <div className="out-tabs" data-testid="ctx-board-head">
                <span className="out-title">
                  <Icon name="list" size={13} /> 上下文看板
                  <em>只看本任务这段对话</em>
                </span>
                <span className="spacer" />
                <button className="btn sm ghost" data-testid="ctx-board-close" onClick={() => setCtxBoard(false)}>
                  <Icon name="x" size={13} /> 回到产物
                </button>
              </div>
              <div className="ctx-board-body" data-testid="ctx-board">
                <SessionContext convId={`task-${task.id}`} turns={turns} />
              </div>
            </>
          ) : cur ? (
            <>
              <div className="out-tabs">
                <span className="out-title">
                  <Icon name="file" size={13} /> 产物
                  <em>#{shown?.n ?? cur.n}</em>
                  {updating && <em className="muted">更新中…</em>}
                </span>
                <span className="spacer" />
                {shown?.ai?.text && shown.ai.status === "done" && (
                  <button className="btn sm ghost" onClick={() => void navigator.clipboard.writeText(shown.ai!.text)}>
                    <Icon name="copy" size={13} /> 复制
                  </button>
                )}
                {(cur.ai?.traceFile || shown?.ai?.traceFile) && (
                  <button className="btn sm ghost" onClick={() => void api.openPath((cur.ai?.traceFile || shown?.ai?.traceFile)!)}>
                    trace
                  </button>
                )}
              </div>
              {/* 左边只放阶段产物（比如方案设计生成后的内容）；思考、工具调用这些过程在右侧事件流里 */}
              <div className="out-body" data-testid="out-body">
                {shown?.ai?.text && (shown.ai.status === "done" || updating) ? (
                  shownCrUrl ? (
                    <ReportFrame url={shownCrUrl} />
                  ) : (
                    <Markdown text={shownMd} />
                  )
                ) : cur.ai && (cur.ai.status === "error" || cur.ai.status === "aborted") ? (
                  // 失败 / 中断且没有可回退的旧产物：提示见右侧；有旧产物时上面分支已显示
                  <div className="out-empty">这一轮没有产出，详情见右侧对话</div>
                ) : cur.ai?.status === "running" ? (
                  <div className="out-empty">这一轮正在执行，产出会实时出现在这里…</div>
                ) : (
                  <div className="out-empty">这一轮还没有产出</div>
                )}
              </div>
            </>
          ) : (
            <div className="task-empty" data-testid="task-empty">
              <div className="hero-mark">
                <Icon name="spark" size={22} />
              </div>
              <h2>{short(task.title, 40)}</h2>
              <p className="muted">
                {task.repos.length ? "" : "先在上方关联这个需求要改的代码仓库，"}
                点上方流程条里灰色的步骤（或输入框旁的推进按钮）选一步（业务分析、方案设计……），那一步的产物会放在这里；右侧只有确认要改产物时才会同步左侧，先给建议、确认后再写入，以及闲聊，都不动左侧。
              </p>
            </div>
          )}
        </div>

        <div
          className="task-resizer"
          data-testid="task-resizer"
          role="separator"
          aria-orientation="vertical"
          title={flowMode === "normal" ? "拖动调整右侧宽度，双击恢复默认" : "点击中间的箭头恢复"}
          onMouseDown={startFlowResize}
          onDoubleClick={() => {
            setFlowMode("normal");
            setFlowW(FLOW_DEFAULT);
            localStorage.removeItem("task.flowW");
          }}
        >
          <div className="rz-grip" onMouseDown={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}>
            <button
              type="button"
              className="rz-btn rz-left"
              data-testid="flow-expand"
              title={flowMode === "hidden" ? "恢复" : "右侧铺满"}
              onClick={() => setFlowMode(flowMode === "hidden" ? "normal" : "full")}
              disabled={flowMode === "full"}
            >
              <Icon name="right" size={14} />
            </button>
            <button
              type="button"
              className="rz-btn rz-right"
              data-testid="flow-collapse"
              title={flowMode === "full" ? "恢复" : "收起右侧（左侧铺满）"}
              onClick={() => setFlowMode(flowMode === "full" ? "normal" : "hidden")}
              disabled={flowMode === "hidden"}
            >
              <Icon name="right" size={14} />
            </button>
          </div>
        </div>
        <aside className="task-flow">
          <div className="flow-head">
            <b>对话</b>
            <span className="muted">{rounds.length} 轮</span>
          </div>
          <div className="flow-wrap">
            <TurnRail scroller={flow} turns={railTurns} onReveal={revealTurn} />
            <div className="flow-list" ref={flow} data-testid="task-flow">
              {!rounds.length && <div className="flow-empty">还没有对话，发出第一条指令后会记录在这里</div>}
              {hiddenRounds > 0 && (
                <button type="button" className="flow-more" data-testid="flow-more" onClick={() => setShowRounds(n => n + 30)}>
                  显示更早的 {Math.min(30, hiddenRounds)} 轮（还有 {hiddenRounds} 轮）
                </button>
              )}
              {roundsView}
            </div>
            <JumpToBottom scroller={flow} show={rounds.length > 0 && !atBottom} />
          </div>

          <div className="flow-composer">
            {info?.problem && <div className="inline-warn">{info.problem}</div>}
            {advNote && <div className="inline-warn" data-testid="adv-note">{advNote}</div>}
            {groupWaiting.length > 0 && (
              <div className="queued-list" data-testid="group-queued-list">
                {groupWaiting.map(m => (
                  <div className="queued-item" key={m.reqId} data-testid="group-queued-item">
                    <span className="queued-tag">群消息排队中</span>
                    <span className="queued-text" title={m.text}>
                      {m.text}
                    </span>
                    {!!m.images?.length && <span className="queued-tag">{m.images.length} 张图</span>}
                  </div>
                ))}
              </div>
            )}
            <QueuedList items={chat.queued} onCancel={chat.dequeue} onEdit={chat.editQueued} onSendNow={chat.sendQueuedNow} paused={chat.queuePaused} />
            <div className="composer" data-testid="task-composer">
              <div className="composer-grip" data-testid="task-input-grip" title="拖动调整输入框高度" onMouseDown={startInputResize} />
              <ImageStrip images={pics.images} error={pics.error} onRemove={pics.remove} />
              <PasteStrip pastes={pasted.pastes} error={pasted.error} onRemove={pasted.remove} onBack={id => { const t = pasted.take(id); if (t) { setInput(v => (v && !/\s$/.test(v) ? v + "\n" : v) + t); area.current?.focus(); } }} />
              {slash.chip}
              {slash.menu}
              <textarea
                ref={area}
                data-testid="task-input"
                rows={2}
                style={{ minHeight: taH, maxHeight: "45vh" }}
                value={input}
                placeholder={
                  running
                    ? liveAsk
                      ? "AI 在等你回答上面的问题：在卡片里选 / 填，或点跳过；在这里输入口令 / 补充会直接当回答发过去"
                      : "AI 正在跑，Enter 排队，跑完自动发送…（也可点右下角停止）"
                    : slash.hasPick
                      ? "补充这次的具体指令，然后发送（Enter）"
                      : activeProductStep
                        ? `问「${activeProductStep.name}」或说「把…改成/补上…」——确认要改产物才会同步左侧`
                        : "想改、想问、输入 / 选动作或技能，也可拖入文件或粘贴图片（Enter 发送，Shift+Enter 换行）"
                }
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
              />
              {/* 左边是模型选择（栏窄时自己换行），右边是操作按钮（永远在、不会被挤出去） */}
              <div className="composer-row flow-row">
                <div className="row-pickers">
                  <ProviderPicker providers={state.providers} value={provider} onChange={chat.setProvider} disabled={running} />
                  <ModelPicker provider={provider} info={info} value={chat.model} onChange={chat.setModel} effort={chat.effort} onEffortChange={chat.setEffort} disabled={running} />
                </div>
                <div className="row-actions">
                  <button type="button" className="icon-btn" data-testid="task-advance-btn" title="推进任务：选下一步（业务分析 / 方案设计 / 进行开发 / 代码CR / 你配置的动作）" onClick={() => (setAdvStepId(null), setAdvOpen(true))} disabled={!!info?.problem}>
                    <Icon name="spark" size={20} />
                  </button>
                  <button type="button" className="icon-btn" title="添加文件（插入路径）" onClick={() => void attach("file")} disabled={running}>
                    <Icon name="file" size={20} />
                  </button>
                  <button type="button" className="icon-btn" title="添加文件夹（插入路径）" onClick={() => void attach("folder")} disabled={running}>
                    <Icon name="folder" size={20} />
                  </button>
                  {running ? (
                    <button className="send stop" data-testid="task-stop" title="停止" onClick={() => session && chat.abort(session.id)}>
                      <Icon name="stop" size={19} />
                    </button>
                  ) : (
                    <button className="send" data-testid="task-send" title="发送" onClick={() => send()} disabled={(!slash.hasPick && !input.trim() && !pics.images.length && !pasted.pastes.length) || !!info?.problem}>
                      <Icon name="send" size={20} strokeWidth={2.2} />
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </aside>
      </div>
    </section>
  );
}
