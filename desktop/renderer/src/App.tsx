import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentType, type CSSProperties } from "react";
import type { AppState, GroupInboundDTO, TodoItemDTO } from "../../shared/api";
import { api } from "./api";
import { parseCfg } from "./lib/configEdit";
import { ApprovalModalHost } from "./components/ApprovalModal";
import { ApprovalsProvider } from "./lib/approvals";
import { Dock, type DockItem } from "./components/Dock";
import { Icon, type IconName } from "./components/Icon";
import { Logo } from "./components/Logo";
import { PluginRail } from "./components/PluginRail";
import { PluginView } from "./components/PluginView";
import type { UiPlugin } from "../../shared/pluginhost";
import type { ConnKind } from "../../shared/connections";
import { UpdateDialog } from "./components/UpdateDialog";
import { isRunning, useChatStore, type Session } from "./lib/chatStore";
import { splitSessionNav } from "./lib/navList";
import { PHASE_TEXT, TIME_GROUPS, splitTaskNav, taskPhase, timeGroup, useTaskStore, type Task, type TaskSeed } from "./lib/taskStore";
import { Automations } from "./pages/Automations";
import { Defects } from "./pages/Defects";
import { useDefects } from "./lib/defects";
import { artifactBlock, asksQuestion, groupStepIntent, isApprovalToApply, latestProductsFromTurns, productRevisionExtra, resolveMentionedProduct, resolveProductRevision, waitsForApproval } from "./lib/taskArtifacts";
import { composeStep, visibleSteps } from "./lib/actionSteps";
import { GROUP_ANSWER_GUIDE } from "../../../src/prompt/group";
import { groupTag } from "../../../src/channels/group-task";
import { ENTRY_NAME } from "../../shared/defects";
import type { DbFocus, DbRunReq } from "../../shared/db";
import { SOURCE_TEXT, TaskPage, preamble, sigOf } from "./pages/Task";
import { bugFingerprint, bugListText, repoStatusText } from "./lib/taskDirs";
import { updateSkip, useUpdate } from "./lib/update";
import { Assistant } from "./pages/Assistant";
import { Chat } from "./pages/Chat";
import { Home } from "./pages/Home";
import { Workbench } from "./pages/Workbench";
import { Database } from "./pages/Database";
import { Logs } from "./pages/Logs";
import { Plugins } from "./pages/Plugins";
import { Replay } from "./pages/Replay";
import { Settings } from "./pages/Settings";

/** 右上角工具按钮（再点一次回到对话） */
const TOOLS: Array<{ id: string; label: string; icon: IconName }> = [
  { id: "automation", label: "自动化任务", icon: "timer" },
  { id: "replay", label: "回放", icon: "history" },
];

/** 标题栏里 logo 旁的页面名（Dock 只在首页，其它页面靠它知道自己在哪） */
const PAGE_NAME: Record<string, string> = { logs: "日志", chat: "对话", workbench: "工作台", task: "任务", database: "数据库", plugins: "插件中心", plugin: "插件", defects: "缺陷", automation: "自动化任务", replay: "回放", settings: "设置" };

export type Theme = "light" | "dark";

const NAV_W_KEY = "harness.nav.w";
const NAV_DEFAULT = 260;
const NAV_MIN = 180;
const NAV_MAX = 480;
const NAV_COLLAPSED_KEY = "harness.nav.collapsed";
/** 折叠后只剩图标的宽度 */
const NAV_ICON_W = 56;

function initialTheme(): Theme {
  return localStorage.getItem("theme") === "light" ? "light" : "dark";
}

function ago(ms: number): string {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return "刚刚";
  if (s < 3600) return `${Math.floor(s / 60)} 分钟前`;
  if (s < 86400) return `${Math.floor(s / 3600)} 小时前`;
  return `${Math.floor(s / 86400)} 天前`;
}

const baseName = (p: string) => p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || p;
const GROUPS_KEY = "harness.nav.groups.collapsed";

export function App() {
  const [state, setState] = useState<AppState | null>(null);
  const refresh = useCallback(() => void api.getState().then(setState), []);
  useEffect(refresh, [refresh]);

  if (!state) return <div className="boot">加载中…</div>;
  return (
    <ApprovalsProvider>
      <Shell state={state} refresh={refresh} />
    </ApprovalsProvider>
  );
}

/** 常驻挂载的页面切走只是 hidden：隐藏期间跳过父组件因会话流式事件（每 100ms 一次）带来的整页重渲染（首页/工作台/数据库/日志/对话/任务页/插件全都受其累）；回到该页时用最新 props 正常渲染，内部状态（输入框/滚动位置/已开的表）不丢 */
const keepAlive = <P extends { active?: boolean }>(C: ComponentType<P>) => memo(C, (prev, next) => !prev.active && !next.active);
const HomePage = keepAlive(Home);
const WorkbenchPage = keepAlive(Workbench);
const DatabasePage = keepAlive(Database);
const LogsPage = keepAlive(Logs);
const ChatPage = keepAlive(Chat);
const TaskPageView = keepAlive(TaskPage);
const PluginViewMemo = memo(PluginView);

function Shell({ state, refresh }: { state: AppState; refresh: () => void }) {
  const store = useChatStore(state);
  const generalAssistant = useChatStore(state, "harness.assistant.v1");
  // 数据库页的助手对话单独存：在数据页里聊的（带库 / 表上下文），离开数据页就不该出现在别的页面右侧
  const dbAssistant = useChatStore(state, "harness.assistant.db.v1");
  /** 任务的对话单独存档，不和普通对话列表混在一起 */
  const taskChat = useChatStore(state, "harness.tasks.chat.v1");
  const tasks = useTaskStore();
  // 绑定了需求群的任务同步给主进程：飞书群里的提问据此按这个需求答、能查关联仓库的代码
  const lastSync = useRef("");
  const lastFp = useRef("");
  useEffect(() => {
    // 指纹先行 + 防抖：会话流式事件每 100ms 变一次，但要同步给主进程的产物只在一轮做完才变。先用廉价指纹（配置哈希 + 每任务的轮次 id/状态/文本长度）挡掉绝大多数刷新，别每 100ms 对所有任务重跑 artifactBlock、逐个查 bug 清单、再整表 JSON.stringify；指纹真变了也等停稳 400ms 再建一次、发一次
    let fpH = 5381;
    const mix = (s: string) => {
      for (let i = 0; i < s.length; i++) fpH = ((fpH * 33) ^ s.charCodeAt(i)) >>> 0;
    };
    mix(state.configText);
    mix(state.larkBound ? "绑" : "未绑");
    for (const t of tasks.tasks) {
      if (t.done) continue;
      mix(t.id); mix(t.title); mix(String(t.updated)); mix(t.groupId ?? ""); mix(t.chatId ?? ""); mix(t.groupReply ?? ""); mix(t.repos.join(","));
      const sess = taskChat.sessions.find(s => s.id === t.sessionId);
      if (sess) {
        mix(sess.provider ?? ""); mix(sess.model ?? "");
        for (const tn of sess.turns) { mix(tn.id); mix(tn.status ?? ""); mix(String(tn.text?.length ?? 0)); }
      }
    }
    const fp = String(fpH);
    if (fp === lastFp.current) return;
    lastFp.current = fp;
    let alive = true;
    const timer = setTimeout(() => {
    const repoCfg = (parseCfg(state.configText)?.repos ?? {}) as Record<string, { path?: string; branches?: { base?: string; test?: string; integration?: string } }>;
    void (async () => {
      const list = await Promise.all(
        tasks.tasks
          .filter(t => !t.done)
          .map(async t => {
            // 任务里已经做出来的产物（业务分析、方案设计……）也交给群里的 AI：群成员问需求时据此回答，不用再从头猜
            const sess = taskChat.sessions.find(s => s.id === t.sessionId);
            const turns = sess?.turns ?? [];
            const artifacts = artifactBlock(turns);
            // 本需求关联的 bug 清单宿主预查后一起给群里的 AI（带缓存，群里问 bug 直接对着清单答）
            const bugList = t.source === "feishu" && t.projectKey ? await api.taskBugs({ projectKey: t.projectKey, title: t.title }).catch(() => null) : null;
            return {
              // 生效群 = 手动绑定的 groupId 优先，没有就用项目默认群 chatId（查需求群时记下的）；
              // 两者都没有才为空：不参与「群 → 任务」绑定，只用于飞书里发 /任务 时列出来供选
              groupId: t.groupId ?? t.chatId ?? "",
              updated: t.updated,
              taskId: t.id,
              title: t.title,
              briefing: [preamble(t, t.repos.filter(n => repoCfg[n]?.path).map(n => ({ name: n, path: t.worktrees?.[n]?.path ?? String(repoCfg[n].path), branches: repoCfg[n]?.branches })), state.larkBound, bugList?.ok ? bugListText(bugList.items) : ""), artifacts].filter(Boolean).join("\n\n"),
              repos: t.repos.filter(n => repoCfg[n]?.path),
              reply: t.groupReply ?? "global",
              ...(sess?.provider ? { provider: sess.provider } : {}),
              ...(sess?.model ? { model: sess.model } : {}),
            };
          }),
      );
      if (!alive) return;
      // AI 输出时对话每个事件都会变，但产物只在一轮做完才变：内容没变就不再同步给主进程
      const sig = JSON.stringify(list);
      if (sig === lastSync.current) return;
      lastSync.current = sig;
      void api.syncTaskGroups(list).catch(() => {}); // 失败不阻塞界面：显示空态/旧数据，下次刷新重试
    })();
    }, 400);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [tasks.tasks, taskChat.sessions, state.configText, state.larkBound]);
  // 飞书需求群里群主的消息：进这个任务自己的对话（带任务完整的上下文 / 产物 / 工具），和在任务页里发一条一样；
  // 跑的时候主进程把过程和结果发回群里。任务的对话正在跑就排队，一个任务一次只处理一条
  const groupQ = useRef<GroupInboundDTO[]>([]);
  const [groupTick, setGroupTick] = useState(0);
  const live = useRef({ tasks: tasks.tasks, sessions: taskChat.sessions, send: taskChat.send, record: taskChat.recordGroup, cfg: state.configText, lark: !!state.larkBound });
  live.current = { tasks: tasks.tasks, sessions: taskChat.sessions, send: taskChat.send, record: taskChat.recordGroup, cfg: state.configText, lark: !!state.larkBound };
  // 群成员在群里 @ 机器人、由主进程答完的一问一答：记进对应任务的事件流（任务页里能看到群里问了什么、答了什么）
  useEffect(
    () =>
      api.onGroupLog(m => {
        const t = live.current.tasks.find(x => x.id === m.taskId);
        if (!t) return;
        live.current.record(t.sessionId, { tag: groupTag(m.userName, m.guest), question: m.question, answer: m.answer, ok: m.ok, startedAt: m.startedAt, endedAt: m.endedAt, ...(m.tokens ? { tokens: m.tokens } : {}) });
      }),
    [],
  );
  useEffect(
    () =>
      api.onGroupInbound(m => {
        const t = live.current.tasks.find(x => x.id === m.taskId);
        const s = t && live.current.sessions.find(x => x.id === t.sessionId);
        if (!t || !s) {
          void api.groupAck(m.reqId, false);
          return;
        }
        const busy = isRunning(s) || groupQ.current.some(q => q.taskId === m.taskId);
        // 先确认主进程还在等这一条（它等了 8 秒没回音会自己接手，这时界面再跑就是同一条消息跑两遍）
        void api.groupAck(m.reqId, true, busy).then(accepted => {
          if (!accepted) return;
          groupQ.current.push(m);
          setGroupTick(n => n + 1);
        });
      }),
    [],
  );
  useEffect(() => {
    if (!groupQ.current.length) return;
    // 拉本需求的关联 bug 清单要等接口：整个处理包成异步（同步判断都在 await 之前，发出去之后这条消息已出队，不会重复处理）
    void (async () => {
    const handled = new Set<string>();
    for (const m of [...groupQ.current]) {
      if (handled.has(m.taskId)) continue;
      handled.add(m.taskId);
      const t = live.current.tasks.find(x => x.id === m.taskId);
      const s = t && live.current.sessions.find(x => x.id === t.sessionId);
      if (!t || !s) {
        groupQ.current = groupQ.current.filter(q => q !== m);
        setGroupTick(n => n + 1);
        void api.groupDrop(m.reqId, "这个任务已经不在了，这条消息没能处理。");
        continue;
      }
      if (isRunning(s)) continue;
      groupQ.current = groupQ.current.filter(q => q !== m);
      setGroupTick(n => n + 1);
      const repoCfg = (parseCfg(live.current.cfg)?.repos ?? {}) as Record<string, { path?: string; branches?: { base?: string; test?: string; integration?: string } }>;
      const repos = t.repos.filter(n => repoCfg[n]?.path).map(n => ({ name: n, path: (t.workspaceMode === "in-repo" ? undefined : t.worktrees?.[n]?.path) ?? String(repoCfg[n].path), branches: repoCfg[n]?.branches }));
      // 本需求的关联 bug 清单宿主预查（带缓存）：清单变了（新提进来 / 关掉了）也重发任务说明带最新清单
      const bugList = t.source === "feishu" && t.projectKey ? await api.taskBugs({ projectKey: t.projectKey, title: t.title }).catch(() => null) : null;
      const need = s.turns.length === 0 || t.ctxSent !== sigOf(t) || (!!bugList?.ok && t.bugFp !== bugFingerprint(bugList.items));
      // 群里说「按对方结论改方案设计」：绑对应步骤 + 改稿预算，最后一条回复同步左侧产物（和任务页追问改产物同一条路）
      const products = latestProductsFromTurns(s.turns);
      const mentionedProd = resolveMentionedProduct(m.text, products);
      const lastUserTurn = [...s.turns].reverse().find(t => t.role === "user");
      const approvalPending = isApprovalToApply(m.text) ? lastUserTurn?.pendingStep : undefined;
      let rev = resolveProductRevision(m.text, products);
      if (!rev && approvalPending) rev = products.find(p => p.name === approvalPending.name) ?? { id: approvalPending.id, name: approvalPending.name, text: "" };
      const holdPending = !rev && (waitsForApproval(m.text) || (asksQuestion(m.text) && !!mentionedProd)) && mentionedProd ? { id: mentionedProd.id, name: mentionedProd.name } : undefined;
      const revExtra = rev ? productRevisionExtra(rev.name, rev.text) : "";
      // 群里点名「联调 / 部署到开发环境 / 提测 / 部署到测试环境」：按对应步骤模板跑（保证建 MR、结果带 MR 链接发回群里），不是让 Agent 临场自己拼流程
      const intent = !rev && repos.length ? groupStepIntent(m.text) : undefined;
      const vs = intent ? visibleSteps(parseCfg(live.current.cfg)) : undefined;
      const stepDef = intent ? (vs!.builtins.find(b => b.id === intent) ?? vs!.custom.find(c => c.replaces === intent && c.replacing)) : undefined;
      const stepText = stepDef
        ? composeStep(stepDef, m.text, { taskTitle: t.title, taskId: t.id, repoPath: repos[0]?.path ?? "未关联仓库", crReportPath: "", crReportUrl: "" })
        : m.text;
      const hint = `（这条消息来自飞书（需求群，或你和机器人的单聊里选定了这个任务）：你的回复会原样发回群里，不要向用户提问等待；写文件 / 执行命令会先在群里问发这条消息的人确认。${m.fromBot ? `（这条是另一个机器人「${m.from || "别的机器人"}」@ 进来的交接消息：按交接内容处理并回复到群里；需要写文件 / 执行命令时先在群里确认，不要擅自扩大范围。）` : m.guest ? `（发消息的是群成员「${m.from || "群成员"}」，不是机器人的主人；主人已允许群成员指挥你改动，只做和这个需求有关的事。）` : ""}${rev ? `\n这一轮要更新任务页左边的「${rev.name}」产物：最后一条回复必须是完整正文，会覆盖原来的产物栏（不要只回「已改好」）。` : ""}${stepDef ? `\n这一轮是按「${stepDef.name}」步骤模板执行的：最后一条回复必须是完整正文（含 MR 链接汇总表），会原样发回群里；模板里的确认环节在群里用文字向发消息的人问一句、等他回复，不要用提问工具（群里没有）。` : ""}\n${GROUP_ANSWER_GUIDE}）`;
      // 多仓现状宿主预查：群里说提测/合并时先看到各仓未提交数，别默认只管主仓
      const repoDirsG = Object.fromEntries(repos.filter(r => r.path).map(r => [r.name, r.path]));
      const repoStatG = t.repos.length > 1 && Object.keys(repoDirsG).length ? await api.repoStatusMulti(repoDirsG).catch(() => null) : null;
      const runInput = [need ? preamble(t, repos, live.current.lark, bugList?.ok ? bugListText(bugList.items) : "") : "", m.context, stepText, hint, revExtra, repoStatG ? repoStatusText(repoStatG) : ""].filter(Boolean).join("\n\n");
      void live.current.send(`${groupTag(m.from, !!m.guest)} ${m.text}`, undefined, runInput, {
        sid: s.id,
        groupReq: m.reqId,
        // 多仓任务：其它仓的工作区一并绑成可写根（主根走 session.workspace 的第一个仓）
        ...(repos.length > 1 ? { workspaceRoots: repos.map(r => r.path) } : {}),
        ...(rev ? { step: { id: rev.id, name: rev.name }, revise: true, rework: true } : stepDef ? { step: { id: stepDef.id, name: stepDef.name } } : {}),
        ...(holdPending ? { pendingStep: holdPending } : {}),
        ...(m.images?.length ? { images: m.images } : {}),
      });
      tasks.update(t.id, { ctxSent: sigOf(t), ...(bugList?.ok ? { bugFp: bugFingerprint(bugList.items) } : {}) });
    }
    })();
  }, [groupTick, taskChat.sessions, tasks.tasks]);
  const [activeTask, setActiveTask] = useState<string | null>(null);
  /** 刚创建 / 刚点到的任务：侧边栏里高亮闪一下 */
  const [flash, setFlash] = useState<{ id: string; n: number } | null>(null);
  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), 2200);
    return () => clearTimeout(t);
  }, [flash]);
  const [assistantWide, setAssistantWide] = useState(false);
  const [dbFocus, setDbFocus] = useState<DbFocus | null>(null);
  const [dbRun, setDbRun] = useState<DbRunReq | null>(null);
  const [navW, setNavW] = useState(() => {
    const v = Number(localStorage.getItem(NAV_W_KEY));
    return Number.isFinite(v) && v >= NAV_MIN && v <= NAV_MAX ? v : NAV_DEFAULT;
  });
  const [navDrag, setNavDrag] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(GROUPS_KEY) ?? "[]");
    } catch {
      return [];
    }
  });
  const toggleGroup = (k: string) =>
    setCollapsedGroups(g => {
      const next = g.includes(k) ? g.filter(x => x !== k) : [...g, k];
      localStorage.setItem(GROUPS_KEY, JSON.stringify(next));
      return next;
    });
  const [navCollapsed, setNavCollapsed] = useState(() => localStorage.getItem(NAV_COLLAPSED_KEY) === "1");
  const toggleNav = () =>
    setNavCollapsed(c => {
      localStorage.setItem(NAV_COLLAPSED_KEY, c ? "0" : "1");
      return !c;
    });
  /** 点左上角的图标 / 名字：回首页 */
  const onHomeClick = () => setTab("home");
  const [tab, setTab] = useState("home");
  /** 右上角的 AI 助手是「哪个页面打开的就只在哪个页面显示」：在数据库页打开，切到别的页面就收起，回来还在 */
  const [assistantTabs, setAssistantTabs] = useState<string[]>([]);
  // 任务页每个任务算一个页面：在这个任务里打开的助手，切到别的任务就不再显示
  const pageKey = tab === "task" ? `task:${activeTask ?? ""}` : tab;
  const assistantOpen = assistantTabs.includes(pageKey);
  const setAssistantOpen = (f: boolean | ((o: boolean) => boolean)) =>
    setAssistantTabs(ts => {
      const cur = ts.includes(pageKey);
      const next = typeof f === "function" ? f(cur) : f;
      return next === cur ? ts : next ? [...ts, pageKey] : ts.filter(x => x !== pageKey);
    });
  /** 右侧助手当前用哪一套对话：数据库页用数据库页自己的，其余页面用通用的（互不串） */
  const assistant = tab === "database" ? dbAssistant : generalAssistant;
  const [dbMounted, setDbMounted] = useState(false);
  const [logsMounted, setLogsMounted] = useState(false);
  useEffect(() => {
    if (tab === "database") setDbMounted(true);
    if (tab === "logs") setLogsMounted(true);
  }, [tab]);
  /** 打开设置时直接定位到哪一项（比如从工作台的「去设置里创建」进来） */
  const [settingsSec, setSettingsSec] = useState<string | undefined>();
  const [settingsConnKind, setSettingsConnKind] = useState<ConnKind | undefined>();
  /** 去「设置 → 连接」，并直接停在对应类别（SSH 插件 → 服务器，数据库 → 数据库……） */
  const manageConnections = useCallback((k?: ConnKind) => { setSettingsConnKind(k); setSettingsSec("connections"); setTab("settings"); }, []);
  /** 设置 / 回放再点一次、或点「返回」时回到的主页面（首页或对话） */
  const mainTab = useRef("home");
  useEffect(() => {
    if (tab === "home" || tab === "chat" || tab === "workbench" || tab === "plugins" || tab === "database" || tab === "logs" || tab === "task") mainTab.current = tab;
  }, [tab]);
  const defects = useDefects();

  // 右侧插件栏：带界面的已装插件；点开过的界面保持挂载（只留最近 3 个，防插件多了耗 CPU/内存），切走再回来不丢状态
  const [uiPlugins, setUiPlugins] = useState<UiPlugin[]>([]);
  const [openedPlugins, setOpenedPlugins] = useState<string[]>([]);
  const [activePlugin, setActivePlugin] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const load = () =>
      api
        .pluginUiList()
        .then(l => live && setUiPlugins(l))
        .catch(() => {}); // 失败不阻塞界面：显示空态/旧数据，下次刷新重试
    void load();
    window.addEventListener("harness:plugins-changed", load);
    return () => {
      live = false;
      window.removeEventListener("harness:plugins-changed", load);
    };
  }, []);
  useEffect(() => {
    const ids = new Set(uiPlugins.map(p => p.id));
    setOpenedPlugins(o => (o.every(id => ids.has(id)) ? o : o.filter(id => ids.has(id))));
    if (activePlugin && !ids.has(activePlugin)) {
      setActivePlugin(null);
      setTab(t => (t === "plugin" ? mainTab.current : t));
    }
  }, [uiPlugins, activePlugin]);
  const openPlugin = (id: string) => {
    if (tab === "plugin" && activePlugin === id) return setTab(mainTab.current);
    setOpenedPlugins(o => [...o.filter(x => x !== id), id]); // 移到末尾：插件界面只常驻最近 3 个（见下方渲染处），当前打开的永远在挂载的几个里
    setActivePlugin(id);
    setTab("plugin");
  };
  const defectCount = defects?.enabled ? defects.items.length : 0;
  const defectNew = defects?.enabled ? defects.items.filter(d => d.isNew).length : 0;
  // 点了「有新问题」的系统通知：直接打开列表
  useEffect(() => api.onDefectsOpen(() => setTab("defects")), []);
  // 从设置里回来：可能刚改了项目管理工具，重新拉一次
  const prevTab = useRef("home");
  useEffect(() => {
    if (prevTab.current === "settings" && tab !== "settings") void api.defectsRefresh();
    prevTab.current = tab;
  }, [tab]);
  const [theme, setTheme] = useState<Theme>(initialTheme);
  const update = useUpdate();
  const [updateOpen, setUpdateOpen] = useState(false);
  // 首次打开、还没绑飞书：引导创建飞书智能体（点过「不再提示」就不弹）
  // 有新版本：标题栏最左边（工具区最外面）出现一个醒目的「新版本」胶囊，所有平台一样；点开是不挡操作的浮层。
  // 检测到新版本只提示，不会自己下载：点胶囊看更新说明，用户确认后才开始下载（进度显示在胶囊上），下完空闲时自动安装并重启。
  const updPct = update?.state === "downloading" ? (update.percent ?? 0) : undefined;
  const hasUpdate = !!update && !!update.latest && (update.state === "available" || update.state === "downloading" || update.state === "downloaded" || (update.state === "error" && !!update.latest)) && !(update.state === "available" && updateSkip.isSkipped(update.latest));
  const updLabel = !update
    ? ""
    : update.state === "downloading"
      ? `正在更新 ${updPct ?? 0}%`
      : update.state === "downloaded"
        ? update.canAutoInstall
          ? "已下载 · 空闲时自动安装"
          : "重启更新"
        : update.state === "error"
          ? "更新失败 · 查看"
          : `新版本 v${update.latest}`;

  // layout 阶段就写主题，避免首帧仍按浅色 :root 画一截（系统标题栏颜色仍走下面的 setTheme）
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("theme", theme);
  }, [theme]);
  useEffect(() => {
    // 按钮区颜色取标题栏实际底色（--nav 的计算值）：标题栏、侧栏、状态栏共用 --nav，
    // 主进程那边若再写一份死颜色迟早和这里漂移出一道看得见的缝
    const nav = getComputedStyle(document.documentElement).getPropertyValue("--nav").trim();
    void api.setTheme(theme, /^#[0-9a-f]{6}$/i.test(nav) ? nav : undefined);
  }, [theme]);

  const sessions = useMemo(() => [...store.sessions].sort((a, b) => b.updated - a.updated), [store.sessions]);
  const defaultWs = state.workspace;
  const { pinned: pinnedChats, suspended: suspendedChats } = useMemo(() => splitSessionNav(sessions), [sessions]);
  const groups = useMemo(() => {
    // 工作区分组里不放已置顶 / 已挂起的（它们各自有单独分组）
    const skip = new Set([...pinnedChats, ...suspendedChats].map(s => s.id));
    const m = new Map<string, Session[]>();
    for (const s of sessions) {
      if (skip.has(s.id)) continue;
      const k = s.workspace ?? defaultWs;
      m.set(k, [...(m.get(k) ?? []), s]);
    }
    return [...m.entries()]
      .map(([ws, list]) => ({ ws, list, latest: Math.max(0, ...list.map(x => x.updated)) }))
      .sort((x, y) => y.latest - x.latest);
  }, [sessions, defaultWs, pinnedChats, suspendedChats]);
  const [prefill, setPrefill] = useState<{ text: string; n: number } | null>(null);
  const openChat = (opt?: { workspace?: string; prompt?: string }) => {
    store.newChat(opt?.workspace);
    if (opt?.prompt) setPrefill(p => ({ text: opt.prompt!, n: (p?.n ?? 0) + 1 }));
    setTab("chat");
  };
  const toggle = (id: string) => setTab(t => (t === id ? mainTab.current : id));
  const anyRunning = store.sessions.some(isRunning) || generalAssistant.sessions.some(isRunning) || dbAssistant.sessions.some(isRunning) || taskChat.sessions.some(isRunning);

  const openTask = (id: string, known?: Task) => {
    const t = known ?? tasks.tasks.find(x => x.id === id);
    if (!t) return;
    taskChat.setActiveId(t.sessionId);
    setActiveTask(id);
    setTab("task");
  };
  /** 点击需求：在左侧创建一个任务（同一个需求只建一次）；open=true 时直接打开 */
  const taskFromItem = (item: TaskSeed, open = false) => {
    let t = tasks.find(item.source, item.id);
    if (!t) {
      const sid = taskChat.newChat(undefined, { title: item.title, bare: true });
      t = tasks.add(item, sid);
    } else {
      tasks.quiet(t.id, { title: item.title, node: item.node, sub: item.sub, url: item.url, projectKey: item.projectKey ?? t.projectKey, start: item.start, end: item.end, done: false });
    }
    setFlash({ id: t.id, n: Date.now() });
    if (open) openTask(t.id, t);
  };
  const removeTask = (id: string) => {
    const t = tasks.tasks.find(x => x.id === id);
    if (t) {
      taskChat.remove(t.sessionId);
      // 清掉它的独立工作区目录（有没提交的改动 git 会拒绝，那就留着；分支一直保留）
      const wts = Object.entries(t.worktrees ?? {}).map(([name, w]) => ({ name, path: w.path }));
      if (wts.length) void api.taskWorktreeRemove(wts).catch(() => {}); // 失败不阻塞界面：显示空态/旧数据，下次刷新重试
    }
    tasks.remove(id);
    if (activeTask === id) {
      setActiveTask(null);
      setTab("workbench");
    }
  };
  const sessionById = useMemo(() => new Map(taskChat.sessions.map(s => [s.id, s])), [taskChat.sessions]);
  const sessionOf = (t: Task) => sessionById.get(t.sessionId);
  const taskTime = (t: Task) => Math.max(t.updated, sessionOf(t)?.updated ?? 0);
  const { pinned: pinnedTasks, open: openTasks, suspended: suspendedTasks, done: doneTasks } = useMemo(() => splitTaskNav(tasks.tasks), [tasks.tasks]);
  const taskedKeys = useMemo(() => new Set(tasks.tasks.map(t => t.source + t.itemId)), [tasks.tasks]);
  const [doneOpen, setDoneOpen] = useState(false);
  const [suspendedOpen, setSuspendedOpen] = useState(true);
  const [chatSuspendedOpen, setChatSuspendedOpen] = useState(true);
  const toggleTaskPin = (t: Task) => tasks.quiet(t.id, t.pinned ? { pinned: false, pinnedAt: undefined } : { pinned: true, pinnedAt: Date.now() });
  const toggleTaskSuspend = (t: Task) => tasks.quiet(t.id, { suspended: !t.suspended });
  const toggleChatPin = (s: Session) => store.patch(s.id, s.pinned ? { pinned: false, pinnedAt: undefined } : { pinned: true, pinnedAt: Date.now() });
  const toggleChatSuspend = (s: Session) => store.patch(s.id, { suspended: !s.suspended });
  /** 侧边栏：对话页只放对话；工作台 / 任务页只在有任务时才出现，而且只放任务。两边互不混 */
  const onChat = tab === "chat";
  const showNav = onChat || ((tab === "workbench" || tab === "task") && tasks.tasks.length > 0);
  const curTask = tasks.tasks.find(t => t.id === activeTask) ?? null;
  const assistantRunning = generalAssistant.sessions.some(isRunning) || dbAssistant.sessions.some(isRunning);

  // Ctrl+Alt+I 唤起 / 收起 AI 助手
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.altKey && e.key.toLowerCase() === "i") {
        e.preventDefault();
        setAssistantOpen(o => !o);
      }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  const renderTaskItem = (t: Task, o?: { pinned?: boolean; suspended?: boolean }) => {
    const ph = taskPhase(t, sessionOf(t));
    return (
      <div
        key={t.id}
        data-testid="task-item"
        data-phase={o?.suspended ? "suspended" : ph}
        className={`session task-item ${tab === "task" && activeTask === t.id ? "active" : ""} ${flash?.id === t.id ? "flash" : ""} ${o?.pinned ? "pinned" : ""}`}
        title={t.title}
        ref={el => {
          if (flash?.id === t.id) el?.scrollIntoView({ block: "nearest" });
        }}
        onClick={() => openTask(t.id)}
      >
        {ph === "running" ? <span className="spinner session-ico" /> : o?.pinned ? <Icon name="pin" size={14} /> : o?.suspended ? <Icon name="pause" size={14} /> : <Icon name="list" size={14} />}
        <span className="task-item-main">
          <span className="session-title">{t.title}</span>
          <span className="task-item-sub">
            {SOURCE_TEXT[t.source]}
            {o?.suspended ? <em className="ph suspended">挂起{ph === "broken" ? " · 已中断" : ""}</em> : <em className={`ph ${ph}`}>{PHASE_TEXT[ph]}</em>}
          </span>
        </span>
        <span className="session-actions">
          <button
            className="session-act"
            title={t.pinned ? "取消置顶" : "置顶"}
            data-testid="task-pin"
            onClick={e => {
              e.stopPropagation();
              toggleTaskPin(t);
            }}
          >
            <Icon name="pin" size={12} />
          </button>
          {/* 已完成又没挂起的（在「已完成」组里渲染的）不再给挂起按钮；已挂起的已完成任务保留「恢复」以便清掉标记 */}
          {!(t.done && !t.suspended) && (
            <button
              className="session-act"
              title={t.suspended ? "恢复（取消挂起）" : "挂起（先放一边，以后再继续）"}
              data-testid="task-suspend"
              onClick={e => {
                e.stopPropagation();
                toggleTaskSuspend(t);
              }}
            >
              <Icon name={t.suspended ? "play" : "pause"} size={12} />
            </button>
          )}
          <button
            className="session-act danger"
            title="放弃任务"
            onClick={e => {
              e.stopPropagation();
              removeTask(t.id);
            }}
          >
            <Icon name="x" size={13} />
          </button>
        </span>
      </div>
    );
  };

  const renderChatItem = (s: Session, o?: { pinned?: boolean; suspended?: boolean }) => (
    <div
      key={s.id}
      data-testid="session-item"
      className={`session ${tab === "chat" && store.activeId === s.id ? "active" : ""} ${o?.pinned ? "pinned" : ""} ${o?.suspended ? "suspended" : ""}`}
      onClick={() => {
        store.setActiveId(s.id);
        setTab("chat");
      }}
    >
      {isRunning(s) ? <span className="spinner session-ico" /> : o?.pinned ? <Icon name="pin" size={14} /> : o?.suspended ? <Icon name="pause" size={14} /> : <Icon name="chat" size={14} />}
      <span className="session-title">{s.title}</span>
      {!o?.suspended && <span className="session-time">{ago(s.updated)}</span>}
      {o?.suspended && <span className="session-time">挂起</span>}
      <span className="session-actions">
        <button
          className="session-act"
          title={s.pinned ? "取消置顶" : "置顶"}
          data-testid="session-pin"
          onClick={e => {
            e.stopPropagation();
            toggleChatPin(s);
          }}
        >
          <Icon name="pin" size={12} />
        </button>
        <button
          className="session-act"
          title={s.suspended ? "恢复（取消挂起）" : "挂起（先放一边，以后再继续）"}
          data-testid="session-suspend"
          onClick={e => {
            e.stopPropagation();
            toggleChatSuspend(s);
          }}
        >
          <Icon name={s.suspended ? "play" : "pause"} size={12} />
        </button>
        <button
          className="session-act danger"
          title="删除"
          onClick={e => {
            e.stopPropagation();
            store.remove(s.id);
          }}
        >
          <Icon name="x" size={13} />
        </button>
      </span>
    </div>
  );

  /** 底部 Dock：只放主要页面和设置；助手 / 缺陷 / 自动化 / 回放 / 主题这些小工具收在底部状态栏右侧 */
  const dockGroups: DockItem[][] = [
    [
      { id: "chat", testid: "nav-chat", label: "对话", icon: "chat", hue: 212, on: tab === "chat", onClick: () => setTab("chat") },
      { id: "workbench", testid: "nav-workbench", label: "工作台", icon: "grid", hue: 24, on: tab === "workbench" || tab === "task", onClick: () => setTab("workbench") },
      { id: "database", testid: "nav-database", label: "数据库", icon: "database", hue: 160, on: tab === "database", onClick: () => setTab("database") },
      { id: "logs", testid: "nav-logs", label: "日志", icon: "search", hue: 190, on: tab === "logs", onClick: () => setTab("logs") },
      { id: "plugins", testid: "nav-plugins", label: "插件中心", icon: "plug", hue: 268, on: tab === "plugins", onClick: () => setTab("plugins") },
    ],
    [
      { id: "settings", testid: "nav-settings", label: "设置", icon: "settings", hue: 218, on: tab === "settings", onClick: () => toggle("settings") },
    ],
  ];

  return (
    <div className="app">
      <header className="titlebar">
        <div className="brand" data-testid="brand" title="首页" onClick={onHomeClick}>
          <Logo size={22} className="brand-logo" />
          {anyRunning && <span className="spinner" style={{ color: "var(--run)", marginLeft: 8 }} />}
        </div>
        {tab !== "home" && PAGE_NAME[tab] && (
          <span className="crumb" data-testid="crumb">
            <Icon name="right" size={12} />
            {PAGE_NAME[tab]}
          </span>
        )}
        {/* 不在首页时，页面入口收在标题栏中间（首页是底部 Dock，两处不同时出现） */}
        {tab !== "home" && (
          <nav className="title-nav" aria-label="应用栏" data-testid="title-nav">
            {dockGroups.map((g, gi) => (
              <div className="title-nav-group" key={gi}>
                {gi > 0 && <span className="title-nav-sep" aria-hidden />}
                {g.map(it => (
                  <button key={it.id} type="button" className={`tn-btn ${it.on ? "on" : ""}`} data-testid={it.testid} title={it.label} aria-label={it.label} aria-current={it.on ? "page" : undefined} onClick={it.onClick}>
                    <Icon name={it.icon} size={17} />
                    {it.dot && <span className={`tn-dot ${it.dot}`} />}
                  </button>
                ))}
              </div>
            ))}
          </nav>
        )}
        <span className="spacer" />
        {/* 小工具：助手 / 缺陷 / 自动化 / 回放 / 主题（底部状态栏已取消，放回标题栏右侧） */}
        <div className="titlebar-tools">
          {hasUpdate && (
            <button
              className={`upd-pill ${update!.state}`}
              data-testid="update-pill"
              style={updPct !== undefined ? ({ "--p": `${updPct}%` } as CSSProperties) : undefined}
              title={
                update!.state === "downloading"
                  ? `正在下载 v${update!.latest}（${updPct ?? 0}%），下载完会自动安装并重新打开；点一下查看`
                  : update!.state === "downloaded"
                    ? update!.canAutoInstall
                      ? `v${update!.latest} 已下载，没有任务在跑时会自动安装并重新打开；点一下立即安装`
                      : `v${update!.latest} 已下载，点一下重启并安装`
                    : update!.state === "error"
                      ? `更新失败：${update!.error ?? ""}，点一下重试`
                      : `当前 v${update!.current} → v${update!.latest}，点一下查看更新内容，确认后才会下载`
              }
              onClick={() => {
                // 已下载好的：点一下立即安装；其它（有新版本 / 下载中 / 失败）展开说明，由用户确认后才下载
                if (update!.state === "downloaded") void api.updateInstall();
                else setUpdateOpen(o => !o);
              }}
            >
              <Icon name="updateUp" size={15} />
              <span>{updLabel}</span>
            </button>
          )}
          <button
            className={`tb-btn ${hasUpdate ? "update" : ""} ${updateOpen ? "on" : ""}`}
            data-testid="nav-update"
            data-has-update={hasUpdate ? "1" : "0"}
            title={hasUpdate ? `发现新版本 v${update!.latest}，点击查看` : "检查更新"}
            aria-label={hasUpdate ? `发现新版本 v${update!.latest}` : "检查更新"}
            onClick={() => {
              // 有新版本直接看；没有就顺手检查一次，弹窗里显示结果
              if (!hasUpdate && update?.state !== "checking" && update?.state !== "available" && update?.state !== "downloaded") void api.updateCheck();
              setUpdateOpen(true);
            }}
          >
            <Icon name="cloud" size={16} />
            {hasUpdate && <span className="tb-dot update" />}
          </button>
          <button className={`tb-btn ${assistantOpen ? "on" : ""}`} data-testid="nav-assistant" title="AI 助手 (Ctrl + Alt + I)" aria-label="AI 助手" onClick={() => setAssistantOpen(o => !o)}>
            <Icon name="bot" size={16} />
            {assistantRunning && !assistantOpen && <span className="tb-dot" />}
          </button>
          {defects?.enabled && (
            <button
              className={`tb-btn ${tab === "defects" ? "on" : ""}`}
              data-testid="nav-defects"
              aria-label={defectCount > 0 ? `${ENTRY_NAME[defects.source ?? "feishu"]}：${defectCount} 个待处理${defectNew > 0 ? `（${defectNew} 个新的）` : ""}` : ENTRY_NAME[defects.source ?? "feishu"]}
              title={defectCount > 0 ? `${ENTRY_NAME[defects.source ?? "feishu"]}：${defectCount} 个待处理${defectNew > 0 ? `（${defectNew} 个新的）` : ""}` : ENTRY_NAME[defects.source ?? "feishu"]}
              onClick={() => toggle("defects")}
            >
              <Icon name="bug" size={16} />
              {defectCount > 0 && (
                <span className={`tb-count ${defectNew > 0 ? "new" : ""}`} data-testid="defect-badge">
                  {defectCount > 99 ? "99+" : defectCount}
                </span>
              )}
            </button>
          )}
          {TOOLS.map(t => (
            <button key={t.id} className={`tb-btn ${tab === t.id ? "on" : ""}`} data-testid={`nav-${t.id}`} title={t.label} aria-label={t.label} onClick={() => toggle(t.id)}>
              <Icon name={t.icon} size={16} />
            </button>
          ))}
          <button className="tb-btn" data-testid="theme-toggle" title={theme === "dark" ? "切换到浅色" : "切换到深色"} onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>
            <Icon name={theme === "dark" ? "moon" : "sun"} size={16} />
          </button>
        </div>
      </header>

      <div className="body-row">

      <div style={{ "--nav-w": `${navCollapsed ? NAV_ICON_W : navW}px` } as CSSProperties} className={`body ${assistantOpen ? "has-assistant" : ""} ${!showNav ? "no-nav" : ""} ${navDrag ? "dragging" : ""}`}>
        {showNav && (
          <nav className={`nav ${navCollapsed ? "collapsed" : ""}`} data-testid="nav">
            <button className="nav-fold" data-testid="nav-toggle" title={navCollapsed ? "展开侧边栏" : "折叠侧边栏"} onClick={toggleNav}>
              <Icon name="panel" size={15} />
            </button>
            {onChat && (
              <button
                className="nav-new"
                data-testid="new-chat"
                title="新建对话"
                onClick={() => store.newChat()}
              >
                <Icon name="plus" size={14} />
                <span>新建对话</span>
              </button>
            )}
            <div className="session-list" data-testid="session-list">
              {!navCollapsed && !onChat && (pinnedTasks.length > 0 || openTasks.length > 0 || suspendedTasks.length > 0 || doneTasks.length > 0) && (
                <div className="task-nav" data-testid="task-nav">
                  <div className="task-nav-title">进行中的任务</div>
                  {!pinnedTasks.length && !openTasks.length && <div className="session-empty">没有进行中的任务</div>}
                  {pinnedTasks.length > 0 && (
                    <div className="task-group" data-testid="task-pinned">
                      <div className="task-group-name">置顶</div>
                      {pinnedTasks.map(t => renderTaskItem(t, { pinned: true }))}
                    </div>
                  )}
                  {TIME_GROUPS.map(g => {
                    const list = openTasks.filter(t => timeGroup(taskTime(t)) === g).sort((a, b) => taskTime(b) - taskTime(a));
                    if (!list.length) return null;
                    return (
                      <div key={g} className="task-group">
                        <div className="task-group-name">{g}</div>
                        {list.map(t => renderTaskItem(t))}
                      </div>
                    );
                  })}
                  {suspendedTasks.length > 0 && (
                    <div className="task-group" data-testid="task-suspended">
                      <div className="task-group-name clickable" data-testid="task-suspended-head" onClick={() => setSuspendedOpen(o => !o)}>
                        <Icon name={suspendedOpen ? "down" : "right"} size={11} /> 挂起 · {suspendedTasks.length}
                      </div>
                      {suspendedOpen && suspendedTasks.map(t => renderTaskItem(t, { suspended: true }))}
                    </div>
                  )}
                  {doneTasks.length > 0 && (
                    <div className="task-group">
                      <div className="task-group-name clickable" data-testid="task-done-head" onClick={() => setDoneOpen(o => !o)}>
                        <Icon name={doneOpen ? "down" : "right"} size={11} /> 已完成 · {doneTasks.length}
                      </div>
                      {doneOpen &&
                        doneTasks.map(t => (
                          <div key={t.id} data-testid="task-item" data-phase="done" className={`session task-item ${tab === "task" && activeTask === t.id ? "active" : ""}`} title={t.title} onClick={() => openTask(t.id)}>
                            <Icon name="check" size={14} />
                            <span className="task-item-main">
                              <span className="session-title">{t.title}</span>
                            </span>
                          </div>
                        ))}
                    </div>
                  )}
                </div>
              )}
              {onChat && !pinnedChats.length && !groups.length && !suspendedChats.length && <div className="session-empty">还没有对话</div>}
              {onChat && pinnedChats.length > 0 && (
                <div className="sess-group" data-testid="session-pinned">
                  <div className="sess-group-head static">
                    <Icon name="pin" size={12} />
                    <span className="sess-group-name">置顶</span>
                  </div>
                  {pinnedChats.map(s => renderChatItem(s, { pinned: true }))}
                </div>
              )}
              {(onChat ? groups : []).map(g => {
                const open = !collapsedGroups.includes(g.ws);
                return (
                  <div key={g.ws} className="sess-group" data-testid="session-group">
                    <div className="sess-group-head" title={g.ws} data-testid="session-group-head" onClick={() => toggleGroup(g.ws)}>
                      <Icon name={open ? "down" : "right"} size={12} />
                      <span className="sess-group-name">{baseName(g.ws)}</span>
                      <button
                        className="sess-group-add"
                        data-testid="session-group-del"
                        title="删除这个工作区下的所有对话（不会删除文件夹本身）"
                        onClick={e => {
                          e.stopPropagation();
                          const all = store.sessions.filter(s => (s.workspace ?? defaultWs) === g.ws);
                          if (!window.confirm(`删除「${baseName(g.ws)}」下的 ${all.length} 个对话？\n\n只删对话记录，文件夹和里面的文件不会动。`)) return;
                          for (const s of all) store.remove(s.id);
                        }}
                      >
                        <Icon name="trash" size={13} />
                      </button>
                      <button
                        className="sess-group-add"
                        title="在这个工作区新建对话"
                        onClick={e => {
                          e.stopPropagation();
                          store.newChatWith(g.ws);
                          setTab("chat");
                        }}
                      >
                        <Icon name="plus" size={13} />
                      </button>
                    </div>
                    {open && g.list.map(s => renderChatItem(s))}
                  </div>
                );
              })}
              {onChat && suspendedChats.length > 0 && (
                <div className="sess-group" data-testid="session-suspended">
                  <div className="sess-group-head" data-testid="session-suspended-head" onClick={() => setChatSuspendedOpen(o => !o)}>
                    <Icon name={chatSuspendedOpen ? "down" : "right"} size={12} />
                    <span className="sess-group-name">挂起 · {suspendedChats.length}</span>
                  </div>
                  {chatSuspendedOpen && suspendedChats.map(s => renderChatItem(s, { suspended: true }))}
                </div>
              )}
            </div>
            {/* 折叠时每个对话缩成一个圆形小图标（取标题第一个字），悬停看标题 */}
            {navCollapsed && (
              <div className="session-chips">
                {(onChat ? [] : [...pinnedTasks, ...openTasks].slice(0, 8)).map(t => (
                  <button key={t.id} className={`session-chip task ${tab === "task" && activeTask === t.id ? "active" : ""}`} data-testid="task-chip" title={`任务：${t.title}`} onClick={() => openTask(t.id)}>
                    {Array.from(t.title.replace(/^[【\[\s]+/, ""))[0] ?? "任"}
                    {taskPhase(t, sessionOf(t)) === "running" && <span className="tb-dot" />}
                  </button>
                ))}
                {(onChat ? [...pinnedChats, ...sessions.filter(s => !s.suspended && !s.pinned)] : []).slice(0, 14).map(s => (
                  <button
                    key={s.id}
                    className={`session-chip ${tab === "chat" && store.activeId === s.id ? "active" : ""}`}
                    data-testid="session-chip"
                    title={s.title}
                    onClick={() => {
                      store.setActiveId(s.id);
                      setTab("chat");
                    }}
                  >
                    {Array.from(s.title.trim())[0] ?? "对"}
                    {isRunning(s) && <span className="tb-dot" />}
                  </button>
                ))}
              </div>
            )}
            {!navCollapsed && <div
              className={`nav-resizer ${navDrag ? "dragging" : ""}`}
              data-testid="nav-resizer"
              title="拖动调整宽度，双击恢复默认"
              onDoubleClick={() => {
                setNavW(NAV_DEFAULT);
                localStorage.removeItem(NAV_W_KEY);
              }}
              onPointerDown={e => {
                e.preventDefault();
                const el = e.currentTarget;
                el.setPointerCapture(e.pointerId);
                const left = el.parentElement!.getBoundingClientRect().left;
                setNavDrag(true);
                document.body.classList.add("resizing-nav");
                const move = (ev: PointerEvent) => setNavW(Math.round(Math.min(NAV_MAX, Math.max(NAV_MIN, ev.clientX - left))));
                const up = (ev: PointerEvent) => {
                  el.releasePointerCapture(e.pointerId);
                  el.removeEventListener("pointermove", move);
                  el.removeEventListener("pointerup", up);
                  el.removeEventListener("pointercancel", up);
                  document.body.classList.remove("resizing-nav");
                  setNavDrag(false);
                  localStorage.setItem(NAV_W_KEY, String(Math.round(Math.min(NAV_MAX, Math.max(NAV_MIN, ev.clientX - left)))));
                };
                el.addEventListener("pointermove", move);
                el.addEventListener("pointerup", up);
                el.addEventListener("pointercancel", up);
              }}
            />}
          </nav>
        )}

        <main className="main">
          {state.configError && <div className="topbanner">配置文件有误，已使用上一次可用配置：{state.configError}</div>}
          {/* 首页、对话页常驻挂载，切换标签不丢输入与滚动位置，也不用重复加载天气 */}
          <div className="page-host" hidden={tab !== "home"}>
            <HomePage active={tab === "home"} onOpenPlugin={id => uiPlugins.some(p => p.id.toLowerCase() === id) && openPlugin(uiPlugins.find(p => p.id.toLowerCase() === id)!.id)} />
          </div>
          <div className="page-host" hidden={tab !== "workbench"}>
            <WorkbenchPage state={state} store={store} active={tab === "workbench"} tasked={taskedKeys} onTask={taskFromItem} onOpenSettings={() => setTab("settings")} />
          </div>
          {/* 数据库页：第一次打开后常驻，切走再回来不丢打开的表和写了一半的 SQL */}
          {dbMounted && (
            <div className="page-host" hidden={tab !== "database"}>
              <DatabasePage active={tab === "database"} onManage={() => manageConnections("database")} onFocus={setDbFocus} run={dbRun} />
            </div>
          )}
          {logsMounted && (
            <div className="page-host" hidden={tab !== "logs"}>
              <LogsPage active={tab === "logs"} onManage={() => manageConnections("sls")} />
            </div>
          )}
          {tab === "plugins" && <Plugins state={state} onChanged={refresh} onOpenSettings={() => (setSettingsSec("skills"), setTab("settings"))} />}
          {curTask && (
            <div className="page-host" hidden={tab !== "task"}>
              <TaskPageView key={curTask.id} active={tab === "task"} state={state} task={curTask} chat={taskChat} tasks={tasks} onChanged={refresh} onBack={() => setTab("workbench")} groupWaiting={groupQ.current.filter(q => q.taskId === curTask.id)} />
            </div>
          )}
          <div className="page-host" hidden={tab !== "chat"}>
            <ChatPage active={tab === "chat"} state={state} store={store} onChanged={refresh} prefill={prefill} />
          </div>
          {/* 只常驻最近打开的 3 个插件界面：插件多了每个都是一个完整页面在后台跑（还可能轮询），全留着白白耗 CPU/内存；被挤掉的在插件栏再点一次重新加载 */}
          {openedPlugins.slice(-3).map(id => {
            const p = uiPlugins.find(x => x.id === id);
            return p && (
              <div key={`${p.id}@${p.version}`} className="page-host" hidden={!(tab === "plugin" && activePlugin === id)}>
                <PluginViewMemo plugin={p} theme={theme} active={tab === "plugin" && activePlugin === id} onManageConnections={manageConnections} />
              </div>
            );
          })}
          {tab === "automation" && <Automations state={state} />}
          {tab === "defects" && <Defects result={defects} />}
          {tab === "replay" && <Replay />}
          {tab === "settings" && <Settings initial={settingsSec} initialConnKind={settingsConnKind} state={state} onChanged={refresh} theme={theme} setTheme={setTheme} onBack={() => setTab(mainTab.current)}
              onUseRepo={p => {
                store.newChatWith(p);
                setTab("chat");
              }}
            />}
        </main>
        {assistantOpen && <Assistant key={tab === "database" ? "db" : "general"} state={state} store={assistant} wide={assistantWide} onToggleWide={() => setAssistantWide(w => !w)} onClose={() => setAssistantOpen(false)} db={tab === "database" ? { focus: dbFocus, onRunSql: r => setDbRun({ ...r, n: Date.now() + Math.random() }) } : undefined} />}
      </div>
      {uiPlugins.length > 0 && <PluginRail plugins={uiPlugins} activeId={tab === "plugin" ? activePlugin : null} onOpen={openPlugin} onManage={() => setTab("plugins")} />}
      </div>

      {/* Dock 只在首页出现；其它页面藏起来（点左上角 logo 回首页），页面里的按钮照常能用 */}
      {tab === "home" && (
        <div className="dock-slot float">
          <Dock groups={dockGroups} />
        </div>
      )}

      {updateOpen && update && <UpdateDialog s={update} onClose={() => setUpdateOpen(false)} />}
      <ApprovalModalHost />
    </div>
  );
}
