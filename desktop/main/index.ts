import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, Notification, powerSaveBlocker, protocol, safeStorage, screen, session, shell } from "electron";
import { getAutostart, setAutostart } from "./autostart";
import { ensureDirs, migrateData, readPointer, requestDataDir, resolveLayout, writePointer, type DataDirInfo } from "./datadir";
import fs from "node:fs";
import path from "node:path";
import { Backend } from "./backend";
import { ensureBundledCliOnPath, ensureNpmBinOnPath } from "../../src/tools/cli-spawn";
import { HomeService } from "./home";
import { Updater, type AutoUpdaterLike } from "./updater";
import { loadWinState, saveWinState, usableWinState } from "./winstate";
import type { RunRequest } from "../shared/api";
import { PLUGIN_SCHEME } from "../shared/pluginhost";
import type { ConnectionInput } from "../shared/connections";
import type { SlsQueryReq } from "../shared/sls";
import { hideChildWindows } from "./hide-windows";
import { openInIde, parseIdeId } from "../../src/tools/ide";

// Windows：所有子进程默认不弹控制台窗口（Cursor SDK / 插件 / 第三方包里没写 windowsHide 的 spawn 会一闪而过）
hideChildWindows();

// Windows 任务栏 / 跳转列表认这个 id；不设时容易一直显示旧图标或 Electron 默认图标
if (process.platform === "win32") app.setAppUserModelId("com.mharness.desktop");

// 数据位置（见 datadir.ts）：默认 D:\M-Harness-data（没有 D 盘 / mac / Linux 在用户目录下），不存在就自动创建，可在设置里改；
// 开发模式也一样，首次会把项目根里已有的数据带过来。必须在 ready 之前定好，浏览器存储也跟着走
const appData = app.getPath("appData");
const systemUserData = app.getPath("userData");
const layout = (() => {
  const l = resolveLayout({ packaged: app.isPackaged, cwd: process.cwd(), appData, forced: process.env["HARNESS_DATA_DIR"] });
  try {
    const fresh = !fs.existsSync(l.home);
    ensureDirs(l);
    const mig = readPointer(appData).migrate;
    if (mig) {
      migrateData(mig, l);
      writePointer(appData, { dir: l.home }); // 迁完了，去掉「待迁移」标记
    } else if (fresh && !app.isPackaged && l.source === "default") {
      // 开发模式以前把数据放在项目根：默认目录第一次建出来时，把已有的配置 / 令牌 / 任务一次性带过来（旧的原样保留）
      migrateData({ home: process.cwd(), userData: systemUserData }, l);
    }
    if (l.userData) app.setPath("userData", l.userData);
    return l;
  } catch (e) {
    // 建不出这个目录（盘不存在 / 没权限）：退回系统默认位置，别让软件起不来。
    // 这是启动期日志设施就绪前的失败：直接往回退目录的 main-errors.log 写一份（不变式 7），再继续启动
    console.error("数据目录不可用，改用系统默认位置：", e);
    try {
      const fb = app.isPackaged ? systemUserData : process.cwd();
      fs.appendFileSync(path.join(fb, "main-errors.log"), `[${new Date().toISOString()}] 数据目录不可用，改用系统默认位置: ${e instanceof Error ? e.stack ?? e.message : String(e)}\n`);
    } catch {
      /* 写不了日志也别挡启动 */
    }
    return { ...l, home: app.isPackaged ? systemUserData : process.cwd(), userData: undefined };
  }
})();
const home = layout.home;
// Cursor Agent 会话存档：任务 → Agent id 落盘，软件重启后「继续」仍能接回同一个 Agent（含它读过的文件和做过的事）
process.env["HARNESS_SESSIONS_FILE"] ||= path.join(home, "cursor-sessions.json");
process.chdir(home);

// 后台任务（飞书通道、自动化、插件、更新检查……）里漏接的异常不该把整个软件打崩 / 弹系统报错框：记到数据目录的 main-errors.log 里继续跑
const origConsoleError = console.error.bind(console);
const origConsoleWarn = console.warn.bind(console);
function logMainError(kind: string, e: unknown) {
  try {
    const file = path.join(home, "main-errors.log");
    if (fs.existsSync(file) && fs.statSync(file).size > 1024 * 1024) fs.renameSync(file, `${file}.1`);
    fs.appendFileSync(file, `[${new Date().toISOString()}] ${kind}: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}\n`);
  } catch {
    /* 写不了日志也别再抛 */
  }
  origConsoleError(kind, e);
}
// 打包版里 console 没人看得见：主进程所有 console.error/warn 都经这里落盘（不变式 7 错误必落盘），
// 守卫防重入（落盘路径再打日志时不递归）。CLI 不走本文件、终端直见不受影响。
let inConsoleSink = false;
function sinkConsole(kind: string, args: unknown[]) {
  if (inConsoleSink) return;
  inConsoleSink = true;
  try {
    logMainError(kind, args.map(a => (a instanceof Error ? a.stack ?? a.message : typeof a === "string" ? a : JSON.stringify(a)?.slice(0, 500) ?? String(a))).join(" "));
  } finally {
    inConsoleSink = false;
  }
}
console.error = (...args: unknown[]) => {
  origConsoleError(...args);
  sinkConsole("console.error", args);
};
console.warn = (...args: unknown[]) => {
  origConsoleWarn(...args);
  sinkConsole("console.warn", args);
};
process.on("uncaughtException", e => logMainError("uncaughtException", e));
process.on("unhandledRejection", e => logMainError("unhandledRejection", e));

let win: BrowserWindow | null = null;
let backend: Backend;
/** 飞书通道运行期间的「防睡眠」句柄 */
let blockerId: number | undefined;

function send(channel: string, payload: unknown) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

const OVERLAY = {
  // 兜底色与渲染层 .titlebar 实际底色（var(--nav)：浅色与内容底 --bg 同为 #f3ecdd、深色 #141414；
  // 高 40px 含 1px 下边线，覆盖层 39px）对齐；正常路径走渲染层在 theme:set 里报的计算色为准
  dark: { color: "#141414", symbolColor: "#c8c8c8", height: 39 },
  light: { color: "#f3ecdd", symbolColor: "#333333", height: 39 },
};

// 窗口/任务栏图标：开发时用仓库里的 build/icon.png；打包后 files 清单不带 build/，
// 图标由 extraResources 放到 resources/icon.png，从那里加载——否则正式版找不到文件、
// 不设窗口图标，任务栏会回落 Electron 默认 atom 标。exe 内嵌图标（桌面/开始菜单快捷方式）
// 走 win.icon 的 icon.ico，与这里是两条路，须同步更新。
const ICON = app.isPackaged
  ? path.join(process.resourcesPath, "icon.png")
  : path.join(app.getAppPath(), "build", "icon.png");

function createWindow() {
  // 记住上次的窗口位置、大小和是否最大化（像桌面软件那样，下次打开还在原来的地方）
  const ws = usableWinState(loadWinState(home), screen.getAllDisplays().map(d => d.workArea), { width: 960, height: 600 }, { width: 1280, height: 820 });
  win = new BrowserWindow({
    width: ws.width,
    height: ws.height,
    ...(ws.x !== undefined && ws.y !== undefined ? { x: ws.x, y: ws.y } : {}),
    minWidth: 960,
    minHeight: 600,
    backgroundColor: "#181818",
    // 先藏着，等首屏主题和页面 ready 再亮，避免启动时左下角闪一截浅色残影
    show: false,
    title: "M-Harness",
    // 窗口图标见上方 ICON：正式版从 resources/icon.png 加载（exe 内嵌图标另走 win.icon）
    ...(fs.existsSync(ICON) ? { icon: ICON } : {}),
    // 无系统菜单栏；自绘标题栏，窗口按钮用系统覆盖层
    titleBarStyle: "hidden",
    ...(process.platform === "darwin" ? { trafficLightPosition: { x: 14, y: 14 } } : { titleBarOverlay: OVERLAY.dark }),
    webPreferences: {
      preload: path.join(__dirname, "../preload/index.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  let revealed = false;
  const reveal = () => {
    if (revealed || !win || win.isDestroyed()) return;
    revealed = true;
    if (ws.maximized) win.maximize();
    win.show();
  };
  win.once("ready-to-show", reveal);
  // 极端情况下 ready-to-show 没来：别一直黑着
  setTimeout(reveal, 4000);
  const w = win;
  let saveTimer: NodeJS.Timeout | undefined;
  const persist = () => {
    if (w.isDestroyed() || w.isMinimized() || w.isFullScreen()) return;
    saveWinState(home, { ...w.getNormalBounds(), maximized: w.isMaximized() });
  };
  const later = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(persist, 600);
  };
  w.on("resize", later);
  w.on("move", later);
  w.on("maximize", later);
  w.on("unmaximize", later);
  w.on("close", () => (clearTimeout(saveTimer), persist()));

  // 右键菜单：输入框里有 剪切 / 复制 / 粘贴 / 全选，选中文字能复制，链接能打开或复制（没有菜单栏，不加这个右键就没反应）
  w.webContents.on("context-menu", (_e, p) => {
    const items: Electron.MenuItemConstructorOptions[] = [];
    if (p.linkURL && /^https?:\/\//i.test(p.linkURL)) items.push({ label: "在浏览器中打开链接", click: () => void shell.openExternal(p.linkURL) }, { label: "复制链接地址", click: () => clipboard.writeText(p.linkURL) }, { type: "separator" });
    if (p.isEditable) items.push({ label: "撤销", role: "undo", enabled: p.editFlags.canUndo }, { label: "重做", role: "redo", enabled: p.editFlags.canRedo }, { type: "separator" }, { label: "剪切", role: "cut", enabled: p.editFlags.canCut }, { label: "复制", role: "copy", enabled: p.editFlags.canCopy }, { label: "粘贴", role: "paste", enabled: p.editFlags.canPaste }, { label: "全选", role: "selectAll" });
    else if (p.selectionText.trim()) items.push({ label: "复制", role: "copy" }, { label: "全选", role: "selectAll" });
    if (!app.isPackaged) items.push({ type: "separator" }, { label: "检查元素", click: () => w.webContents.inspectElement(p.x, p.y) });
    while (items.length && items[items.length - 1].type === "separator") items.pop();
    if (items.length) Menu.buildFromTemplate(items).popup({ window: w });
  });

  // 开发时 F12 打开开发者工具（菜单已去掉）
  if (!app.isPackaged) {
    win.webContents.on("before-input-event", (_e, input) => {
      if (input.type === "keyDown" && input.key === "F12") win?.webContents.toggleDevTools();
    });
  }

  // 界面进程崩了 / 被杀：白屏没法操作，自动重新加载一次界面（数据都在本地）
  w.webContents.on("render-process-gone", (_e, d) => {
    logMainError("render-process-gone", d.reason);
    if (d.reason !== "clean-exit" && !w.isDestroyed()) setTimeout(() => !w.isDestroyed() && w.webContents.reload(), 500);
  });

  // 只允许应用自身页面；外链交给系统浏览器
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, url) => {
    if (!url.startsWith("file://") && !url.startsWith(process.env["ELECTRON_RENDERER_URL"] ?? "\0")) e.preventDefault();
  });

  if (process.env["ELECTRON_RENDERER_URL"]) void win.loadURL(process.env["ELECTRON_RENDERER_URL"]);
  else void win.loadFile(path.join(__dirname, "../renderer/index.html"));
}

/** 新缺陷来了：弹系统通知，点击后回到软件并打开缺陷列表 */
function notifyDefects(title: string, body: string) {
  if (!Notification.isSupported() || process.env["HARNESS_NO_NOTIFY"]) return; // 自动化测试时不弹真的系统通知
  const n = new Notification({ title, body, silent: false });
  n.on("click", () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
    send("defects:open", null);
  });
  n.show();
}

let updater: Updater;
let homeSvc: HomeService;

/** 只有打包后的 Windows 安装版才能应用内更新；其它情况打开 Release 页面 */
async function loadAutoUpdater(): Promise<AutoUpdaterLike> {
  const m: any = await import("electron-updater");
  return (m.autoUpdater ?? m.default?.autoUpdater) as AutoUpdaterLike;
}

function registerIpc() {
  ipcMain.handle("home:weather", (_e, opts) => homeSvc.weather({ refresh: !!opts?.refresh, city: typeof opts?.city === "string" ? opts.city.slice(0, 60) : undefined }));
  ipcMain.handle("home:daily", () => homeSvc.daily());
  ipcMain.handle("home:todos", () => backend.homeTodos());
  ipcMain.handle("update:state", () => updater.state);
  ipcMain.handle("update:check", () => updater.check());
  ipcMain.handle("datadir:get", (): DataDirInfo => ({ current: home, defaultDir: layout.defaultDir, isDefault: path.resolve(home).toLowerCase() === path.resolve(layout.defaultDir).toLowerCase(), stateDir: layout.userData ?? app.getPath("userData") }));
  ipcMain.handle("datadir:set", (_e, dir: unknown) => {
    const r = requestDataDir(appData, { home, userData: app.getPath("userData") }, String(dir ?? ""));
    // 登记成功：重启，下次启动先把旧数据复制到新目录
    if (r.ok && !r.same) setTimeout(() => (app.relaunch(), app.exit(0)), 400);
    return { ok: r.ok, error: r.error };
  });
  ipcMain.handle("autostart:get", () => getAutostart(app));
  ipcMain.handle("autostart:set", (_e, on: unknown) => setAutostart(app, on === true));
  ipcMain.handle("update:download", () => updater.download());
  ipcMain.handle("update:install", () => updater.install());
  ipcMain.handle("state:get", () => backend.getState());
  ipcMain.handle("config:text", () => backend.configText());
  ipcMain.handle("config:save", (_e, text: string) => backend.saveConfig(String(text)));
  ipcMain.handle("workspace:pick", async () => {
    const r = await dialog.showOpenDialog(win!, { properties: ["openDirectory"], title: "选择工作区（沙箱根目录）" });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle("folder:pick", async (_e, title?: string) => {
    const r = await dialog.showOpenDialog(win!, { properties: ["openDirectory", "createDirectory"], title: title ? String(title) : "选择文件夹" });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle("file:pick", async (_e, title?: string) => {
    const r = await dialog.showOpenDialog(win!, { properties: ["openFile"], title: title ? String(title) : "选择文件" });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle("image:save", (_e, bytes: Uint8Array, mime: string) => backend.saveImage(bytes, String(mime ?? "")));
  ipcMain.handle("image:data-url", (_e, p: string) => backend.imageDataUrl(String(p ?? "")));
  const dirMap = (v: unknown): Record<string, string> | undefined => (v && typeof v === "object" ? Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([, d]) => typeof d === "string" && d).map(([k, d]) => [k, String(d)])) : undefined);
  ipcMain.handle("repo:list", (_e, dirs: unknown) => backend.listRepos(dirMap(dirs)));
  ipcMain.handle("repo:status-multi", (_e, dirs: unknown) => backend.repoStatusMulti(dirMap(dirs) ?? {}));
  ipcMain.handle("repo:worktree", (_e, taskId: string, name: string, title: string, adopt?: boolean, storyId?: unknown) => backend.taskWorktree(String(taskId), String(name), String(title ?? ""), !!adopt, typeof storyId === "string" && storyId.trim() ? storyId.trim() : undefined));
  ipcMain.handle("repo:worktree-remove", (_e, items: unknown) =>
    backend.taskWorktreeRemove(Array.isArray(items) ? items.map(i => ({ name: String(i?.name ?? ""), path: String(i?.path ?? "") })) : []),
  );
  ipcMain.handle("automation:list", () => backend.automation.list());
  ipcMain.handle("automation:save", (_e, input: any) => backend.automation.saveItem(input));
  ipcMain.handle("automation:remove", (_e, id: string) => backend.automation.remove(String(id)));
  ipcMain.handle("automation:toggle", (_e, id: string, on: boolean) => backend.automation.setEnabled(String(id), !!on));
  ipcMain.handle("automation:run", (_e, id: string) => backend.automation.runNow(String(id)));
  ipcMain.handle("automation:abort", (_e, id: string) => backend.automation.abort(String(id)));
  ipcMain.handle("defects:get", () => backend.defectsGet());
  ipcMain.handle("defects:refresh", () => backend.defects.forceRefresh());
  ipcMain.handle("defects:seen", () => void backend.defects.markSeen());
  ipcMain.handle("task:bugs", (_e, req: { projectKey?: string; title?: string }) => backend.taskBugs(req ?? {}));
  ipcMain.handle("notify:testers", (_e, req: { projectKey?: string; itemId?: string; chatId?: string; mrs?: Array<{ label: string; url: string }> }) => backend.notifyTesters(req ?? {}));
  ipcMain.handle("defects:transitions", (_e, key: string) => backend.defectTransitions(String(key)));
  ipcMain.handle("defects:transition", (_e, key: string, tid: string) => backend.defectTransition(String(key), String(tid)));
  ipcMain.handle("automation:running", () => backend.automation.list().filter(a => backend.automation.isRunning(a.id)).map(a => a.id));
  ipcMain.handle("repo:sync", (_e, name: string) => backend.repoSync(String(name)));
  ipcMain.handle("perf:log", (_e, label: unknown, ms: unknown, extra: unknown) => {
    try {
      const file = path.join(home, "perf.log");
      if (fs.existsSync(file) && fs.statSync(file).size > 512 * 1024) fs.renameSync(file, `${file}.1`);
      const rec = { at: new Date().toISOString(), label: String(label ?? ""), ms: Number(ms) || 0, ...(extra && typeof extra === "object" ? { extra } : {}) };
      fs.appendFileSync(file, JSON.stringify(rec) + "\n");
    } catch {
      /* 计不上也不影响使用 */
    }
  });
  ipcMain.handle("repo:start-branch", (_e, names: string[], title: string, dirs: unknown, storyId?: unknown) => backend.repoStartBranch(Array.isArray(names) ? names.map(String) : [], String(title ?? ""), dirMap(dirs), typeof storyId === "string" && storyId.trim() ? storyId.trim() : undefined));
  ipcMain.handle("git:ensure-branch", (_e, dir: unknown, branch: unknown) => backend.ensureTaskBranch(String(dir ?? ""), String(branch ?? "")));
  ipcMain.handle("git:fetch", (_e, dir: unknown) => backend.fetchRepo(String(dir ?? "")));
  ipcMain.handle("repo:pending-changes", (_e, dirs: unknown) => backend.repoPendingChanges(dirMap(dirs) ?? {}));
  ipcMain.handle("repo:commit-pending", (_e, items: unknown) =>
    backend.repoCommitPending(
      Array.isArray(items)
        ? items
            .filter(i => i && typeof i === "object")
            .map(i => ({ dir: String((i as any).dir ?? ""), message: String((i as any).message ?? ""), ...(Array.isArray((i as any).files) ? { files: (i as any).files.map(String) } : {}) }))
        : [],
    ),
  );
  ipcMain.handle("repo:diffstat", (_e, names: unknown, dirs: unknown) => backend.repoDiffStat(Array.isArray(names) ? names.map(String) : [], dirMap(dirs)));
  ipcMain.handle("task:folder", async (_e, id: string, open: boolean) => {
    const dir = backend.taskFolder(String(id));
    if (open && !process.env.HARNESS_DBX_OPEN_LOG) await shell.openPath(dir);
    return dir;
  });
  ipcMain.handle("plugins:market", (_e, refresh: boolean) => backend.pluginMarket(refresh));
  ipcMain.handle("plugins:fetch-url", (_e, url: string) => backend.pluginFetchUrl(String(url)));
  ipcMain.handle("plugins:install", (_e, id: string) => backend.pluginInstall(String(id)));
  ipcMain.handle("plugins:uninstall", (_e, id: string) => backend.pluginUninstall(String(id)));
  ipcMain.handle("resources:recommended", (_e, kind: string, refresh?: boolean) => backend.resourceRecommended(String(kind), !!refresh));
  ipcMain.handle("resources:scan", (_e, url: string, kind?: string) => backend.resourceScan(String(url), kind ? String(kind) : undefined));
  ipcMain.handle("resources:add", (_e, key: string) => backend.resourceAdd(String(key)));
  ipcMain.handle("resources:scan-local", (_e, dir: string) => backend.resourceScanLocal(String(dir)));
  ipcMain.handle("resources:sync-platforms", () => backend.resourceSyncPlatforms());
  ipcMain.handle("resources:sync-scan", (_e, id: string) => backend.resourceSyncScan(String(id)));
  ipcMain.handle("connections:list", () => backend.connectionList());
  ipcMain.handle("connections:save", (_e, input: ConnectionInput) => backend.connectionSave(input));
  ipcMain.handle("connections:secrets", (_e, id: string) => backend.connectionSecrets(String(id)));
  ipcMain.handle("connections:remove", (_e, id: string) => backend.connectionRemove(String(id)));
  ipcMain.handle("connections:toggle", (_e, id: string, on: boolean) => backend.connectionToggle(String(id), !!on));
  ipcMain.handle("connections:test", (_e, input: ConnectionInput) => backend.connectionTest(input));
  ipcMain.handle("sls:projects", (_e, connId: string) => backend.slsProjects(String(connId)));
  ipcMain.handle("sls:logstores", (_e, connId: string, project?: string) => backend.slsLogstores(String(connId), project));
  ipcMain.handle("sls:query", (_e, req: SlsQueryReq) => backend.slsQuery(req));
  ipcMain.handle("connections:gitlab-hosts-info", () => backend.gitlabHostsInfo());
  ipcMain.handle("connections:gitlab-from-hosts", () => backend.connectionFromHosts());
  ipcMain.handle("plugins:install-package", (_e, bytes: Uint8Array) => backend.pluginInstallPackage(bytes));
  ipcMain.handle("plugins:install-url", (_e, url: string) => backend.pluginInstallUrl(String(url)));
  ipcMain.handle("plugins:repos", () => backend.pluginRepoList());
  ipcMain.handle("plugins:repo-test", (_e, r: { name?: string; url: string }) => backend.pluginRepoTest(r));
  ipcMain.handle("plugins:repo-add", (_e, r: { id?: string; name?: string; url: string }) => backend.pluginRepoAdd(r));
  ipcMain.handle("plugins:repo-remove", (_e, id: string) => backend.pluginRepoRemove(String(id)));
  ipcMain.handle("plugins:repo-toggle", (_e, id: string, on: boolean) => backend.pluginRepoToggle(String(id), !!on));
  ipcMain.handle("plugins:open-dir", async () => {
    const d = backend.pluginDir();
    fs.mkdirSync(d, { recursive: true });
    const err = await shell.openPath(d);
    return err ? { ok: false, error: err } : { ok: true };
  });
  // 数据库页：库 / schema / 表列表、表结构、看数据、改数据、写 SQL
  ipcMain.handle("db:databases", (_e, id: string) => backend.dbCall(db => db.listDatabases(String(id))));
  ipcMain.handle("db:schemas", (_e, ref) => backend.dbCall(db => db.listSchemas(ref ?? {})));
  ipcMain.handle("db:extensions", (_e, ref) => backend.dbCall(db => db.listExtensions(ref ?? {})));
  ipcMain.handle("db:event-triggers", (_e, ref) => backend.dbCall(db => db.listEventTriggers(ref ?? {})));
  ipcMain.handle("db:tables", (_e, ref) => backend.dbCall(db => db.listTables(ref ?? {})));
  ipcMain.handle("db:search-tables", (_e, keyword) => backend.dbCall(db => db.searchTables(String(keyword ?? ""))));
  ipcMain.handle("db:structure", (_e, ref) => backend.dbCall(db => db.structure(ref ?? {})));
  ipcMain.handle("db:data", (_e, req) => backend.dbCall(db => db.tableData(req ?? {})));
  ipcMain.handle("db:count", (_e, req) => backend.dbCall(db => db.tableCount(req ?? {})));
  ipcMain.handle("db:query", (_e, req) => backend.dbCall(db => db.query(req ?? {}, "ui")));
  ipcMain.handle("db:apply", (_e, req) => backend.dbCall(db => db.applyRows(req ?? {})));
  ipcMain.handle("pluginhost:list", () => backend.pluginUiList());
  ipcMain.handle("pluginhost:connections", (_e, id: string) => backend.pluginConnections(String(id)));
  ipcMain.handle("pluginai:list", () => backend.pluginAiList());
  ipcMain.handle("pluginai:set", (_e, id: string, on: boolean) => backend.pluginAiSet(String(id), !!on));
  ipcMain.handle("pluginhost:trust", (_e, id: string, grants?: string[]) => backend.pluginTrust(String(id), grants));
  ipcMain.handle("pluginhost:db-access", (_e, id: string) => backend.pluginDbAccess(String(id)));
  ipcMain.handle("pluginhost:db-grants", (_e, id: string, ids: string[]) => backend.pluginSetGrants(String(id), ids));
  ipcMain.handle("pluginhost:request", (_e, id: string, method: string, params: unknown, scope?: unknown) => backend.pluginRequest(String(id), String(method), params, scope));
  ipcMain.handle("workbench:todos", () => backend.workbenchTodos());
  ipcMain.handle("workbench:todos-cached", () => backend.workbenchTodosCached());
  ipcMain.handle("workbench:subtask-update", (_e, req) => backend.workbenchSubtaskUpdate(req));
  ipcMain.handle("workbench:subtask-create", (_e, req) => backend.workbenchSubtaskCreate(req));
  ipcMain.handle("workitem:chat", (_e, req) => backend.workItemChat(req));
  ipcMain.handle("workitem:chat-create", (_e, req) => backend.workItemChatCreate(req));
  ipcMain.handle("repo:inspect", (_e, dir: string) => backend.inspectRepo(String(dir)));
  ipcMain.handle("tools:list", () => backend.listTools());
  ipcMain.handle("mcp:status", () => backend.mcpStatus());
  ipcMain.handle("mcp:reconnect", (_e, name: string) => backend.mcpReconnect(String(name)));
  ipcMain.handle("skills:list", () => backend.listSkills());
  ipcMain.handle("skills:read", (_e, name: string) => backend.readSkill(String(name)));
  ipcMain.handle("skills:save", (_e, req) => backend.saveSkill(req ?? {}));
  ipcMain.handle("skills:delete", (_e, name: string) => backend.deleteSkill(String(name)));
  ipcMain.handle("rules:preview", () => backend.rulesPreview());
  ipcMain.handle("provider:models", (_e, name: string, opts) => backend.providerModels(String(name), opts ?? {}));
  ipcMain.handle("repo:branch-info", (_e, dir: string) => backend.branchInfo(String(dir)));
  ipcMain.handle("repo:switch-branch", (_e, dir: string, branch: string) => backend.switchBranch(String(dir), String(branch)));
  ipcMain.handle("repo:branches", (_e, dir: string) => backend.listBranches(String(dir)));
  ipcMain.handle("githost:probe", (_e, req) => backend.probeGitHost(req ?? {}));
  ipcMain.handle("repo:clone", (_e, url: string, parentDir: string, name: string) => backend.cloneRepo(String(url), String(parentDir), String(name)));
  ipcMain.handle("path:open", (_e, p: string) => {
    // 只用于在资源管理器中定位 home 下的文件
    const abs = path.resolve(String(p));
    const rel = path.relative(path.resolve(home), abs);
    if (rel.startsWith("..") || path.isAbsolute(rel)) return; // 必须真的在 home 里面（D:\M-Harness-data-x 这种同前缀的目录不算）
    shell.showItemInFolder(abs);
  });
  ipcMain.handle("path:open-file", async (_e, p: string) => {
    // 渲染层点 file:// 链接打开交付物（CR 报告等）：只开 home 里已存在的文件，扩展名白名单，避免被诱导打开任意程序
    const abs = path.resolve(String(p));
    const rel = path.relative(path.resolve(home), abs);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return "路径不对";
    if (!/\.(html?|pdf|md|txt)$/i.test(abs)) return "不支持打开这类文件";
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return "文件不存在";
    return shell.openPath(abs);
  });
  ipcMain.handle("file:read-text", (_e, p: string) => {
    // 给产物栏内嵌展示读本地交付物（CR 报告 HTML）：只读 home 里的 html，限大小
    const abs = path.resolve(String(p));
    const rel = path.relative(path.resolve(home), abs);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
    if (!/\.html?$/i.test(abs)) return null;
    const st = fs.statSync(abs, { throwIfNoEntry: false });
    if (!st?.isFile() || st.size > 5 * 1024 * 1024) return null;
    return fs.readFileSync(abs, "utf8");
  });
  // 用设置里的「代码跳转 IDE」打开路径（任务工作区目录，或改动列表里的文件:行）
  // 目录：必须在 home/worktrees 下；文件：必须在 home/worktrees 或已登记仓库目录下
  ipcMain.handle("path:open-ide", (_e, req: string | { path?: string; line?: number; ide?: string }) => {
    const body = typeof req === "string" ? { path: req } : (req ?? {});
    const abs = path.resolve(String(body.path ?? ""));
    const wt = path.resolve(home, "worktrees");
    const underWt = (() => {
      const rel = path.relative(wt, abs);
      return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel);
    })();
    const underRepo = Object.values(backend.config.repos ?? {}).some(r => {
      if (!r?.path) return false;
      const root = path.resolve(String(r.path));
      const rel = path.relative(root, abs);
      return rel === "" || (!!rel && !rel.startsWith("..") && !path.isAbsolute(rel));
    });
    if (!underWt && !underRepo) return { ok: false, error: "只能打开任务工作区或已登记仓库里的路径" };
    const ide = parseIdeId(body.ide) ?? parseIdeId(backend.jumpIde());
    const line = typeof body.line === "number" && body.line > 0 ? Math.floor(body.line) : undefined;
    return openInIde(abs, { ide, preferred: ide, ...(line ? { line } : {}) });
  });

  ipcMain.handle("project:feishu-status", () => backend.feishuProjectStatus());
  ipcMain.handle("integration:status", (_e, kind: string) => backend.integrationStatus(String(kind)));
  ipcMain.handle("integration:update", (_e, kind: string) => backend.integrationCheckUpdate(String(kind)));
  ipcMain.handle("integration:install", (_e, kind: string) => backend.integrationInstall(String(kind)));
  ipcMain.handle("integration:login", (_e, kind: string) =>
    backend.integrationLogin(String(kind), {
      onUrl: (url, userCode) => {
        if (/^https:\/\//i.test(url)) void shell.openExternal(url);
        send("integration:login-progress", { kind, url, userCode });
      },
      onStep: text => send("integration:login-progress", { kind, text }),
    }),
  );
  ipcMain.handle("tasks:sync-groups", (_e, list) => backend.syncTaskGroups(Array.isArray(list) ? list : []));
  ipcMain.handle("group:ack", (_e, reqId: string, ok: boolean, queued?: boolean) => backend.groupAck(String(reqId), !!ok, !!queued));
  ipcMain.handle("group:drop", (_e, reqId: string, why: string) => backend.groupDrop(String(reqId), String(why)));
  ipcMain.handle("feishu:bot-check", () => backend.feishuBotCheck());
  ipcMain.handle("feishu:bot-hello", () => backend.feishuBotHello());
  ipcMain.handle("project:feishu-spaces", () => backend.feishuSpaces());
  ipcMain.handle("secret:get", (_e, name: string) => backend.getSecret(String(name)));
  ipcMain.handle("secret:set", (_e, name: string, value: string) => backend.setSecret(String(name), String(value)));
  ipcMain.handle("provider-accounts:list", (_e, type: string, baseURL?: string) => backend.listProviderAccounts(String(type), baseURL ? String(baseURL) : undefined));
  ipcMain.handle("provider-accounts:remember", (_e, req) =>
    backend.rememberProviderAccount({
      type: String(req?.type ?? ""),
      baseURL: req?.baseURL != null ? String(req.baseURL) : undefined,
      apiKey: String(req?.apiKey ?? ""),
      name: req?.name != null ? String(req.name) : undefined,
      email: req?.email != null ? String(req.email) : undefined,
      keyName: req?.keyName != null ? String(req.keyName) : undefined,
    }),
  );
  ipcMain.handle("provider-accounts:forget", (_e, req) =>
    backend.forgetProviderAccount({ type: String(req?.type ?? ""), baseURL: req?.baseURL != null ? String(req.baseURL) : undefined, apiKey: String(req?.apiKey ?? "") }),
  );
  ipcMain.handle("models:list", (_e, req) => backend.listModels(req ?? {}));
  ipcMain.handle("models:test", (_e, req) => backend.testModel(req ?? {}));
  ipcMain.handle("theme:set", (_e, theme: string, titlebarColor?: string) => {
    if (process.platform === "darwin" || !win || win.isDestroyed()) return;
    try {
      const fallback = theme === "light" ? OVERLAY.light : OVERLAY.dark;
      // 渲染层报来的 .titlebar 实际底色优先（--nav 计算值），形状不对（空/老版本桥）才用兜底色
      const color = typeof titlebarColor === "string" && /^#[0-9a-f]{6}$/i.test(titlebarColor.trim()) ? titlebarColor.trim() : fallback.color;
      win.setTitleBarOverlay({ color, symbolColor: fallback.symbolColor, height: fallback.height });
    } catch {
      /* 平台不支持则忽略 */
    }
  });

  ipcMain.handle("run:start", (_e, req: RunRequest) => backend.run(req));
  ipcMain.handle("run:abort", (_e, runKey: string) => backend.abort(runKey));
  ipcMain.handle("run:change-patch", (_e, runId: string, file: string) => backend.runChangePatch(String(runId), String(file)));
  ipcMain.handle("run:change-root", (_e, runId: string) => backend.runChangeRoot(String(runId)));
  ipcMain.handle("run:change-abs", (_e, runId: string, file: string) => backend.runChangeAbs(String(runId), String(file)));
  ipcMain.handle("ask:respond", (_e, id: string, answers: unknown) => backend.respondAsk(String(id), Array.isArray(answers) ? (answers as never) : null));
  ipcMain.handle("ask:list", () => backend.listAsks());
  ipcMain.handle("approval:respond", (_e, id: string, ok: boolean, remember: boolean) =>
    backend.respondApproval(id, !!ok, !!remember),
  );

  ipcMain.handle("trace:list", () => backend.listTraces());
  ipcMain.handle("trace:read", (_e, file: string) => backend.readTrace(String(file)));


  ipcMain.handle("channel:start", () => backend.channelStart());
  ipcMain.handle("channel:stop", () => backend.channelStop());
}

// 插件界面走自定义协议；必须在 ready 之前声明
protocol.registerSchemesAsPrivileged([{ scheme: PLUGIN_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);
const lock = app.requestSingleInstanceLock();
if (!lock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    // 把 npm 全局目录补进 PATH：从图标启动的桌面端常常拿不到它，导致 npm 装的 CLI（lark-cli / meegle / dws）找不到
    ensureBundledCliOnPath(); // 先放随包的 CLI（排最后兜底），npm 目录随后插到它前面
    void ensureNpmBinOnPath();
    // 只放行「读取本机字体列表」（设置里选字体用）和复制到剪贴板；其余权限请求一律拒绝
    session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === "local-fonts" || permission === "clipboard-sanitized-write"));
    backend = new Backend(home, {
      send,
      // 界面已经加载好：飞书群里的消息才能交给界面里任务的对话去处理
      ready: () => !!win && !win.isDestroyed() && !win.webContents.isLoading(),
      keepAwake: on => {
        if (on && blockerId === undefined) blockerId = powerSaveBlocker.start("prevent-app-suspension");
        else if (!on && blockerId !== undefined) {
          powerSaveBlocker.stop(blockerId);
          blockerId = undefined;
        }
      },
      notify: notifyDefects,
      clipboard: { readText: () => clipboard.readText(), writeText: t => clipboard.writeText(t) },
      // 连接里的密码用系统的加密存储（Windows 的 DPAPI 等）；系统不支持时才退回明文
      secrets: {
        encrypt: s => (safeStorage.isEncryptionAvailable() ? `enc:${safeStorage.encryptString(s).toString("base64")}` : `plain:${s}`),
        decrypt: s => (s.startsWith("enc:") ? safeStorage.decryptString(Buffer.from(s.slice(4), "base64")) : s.replace(/^plain:/, "")),
      },
    });
    protocol.handle(PLUGIN_SCHEME, req => backend.pluginHost.serve(req.url));
    // 测试时用 HARNESS_HOME_BASE 指向假的定位 / 天气 / 图片服务
    const hb = process.env["HARNESS_HOME_BASE"];
    homeSvc = new HomeService(home, hb ? { urls: { ip: [`${hb}/ip1`], weather: `${hb}/w`, geocode: `${hb}/geo`, bingApi: `${hb}/bing/api`, bingHost: `${hb}/bing` } } : {});
    setTimeout(() => homeSvc.prefetch(), 300);
    updater = new Updater({
      version: app.getVersion(),
      repo: () => process.env["HARNESS_UPDATE_REPO"] || backend.config.update.repo,
      send: s => send("update:state", s),
      openExternal: url => /^https:\/\/github\.com\//i.test(url) && void shell.openExternal(url),
      canAutoInstall: app.isPackaged && process.platform === "win32",
      busy: () => backend.busy,
      loadAutoUpdater,
      apiBase: process.env["HARNESS_GITHUB_API"],
      webBase: process.env["HARNESS_GITHUB_WEB"],
    });
    updater.start(() => backend.config.update.autoCheck);
    registerIpc();
    createWindow();
    // 后台杂活错开：先让窗口和首屏对话起来，再拉模型列表 / 自动化 / 缺陷 / 飞书（否则开机主进程和界面抢同一会儿）
    setTimeout(() => backend.prefetchModels(), 2500);
    setTimeout(() => backend.startAutomation(), 4000);
    setTimeout(() => backend.startDefects(), 5500);
    setTimeout(() => {
      void backend
        .autoConnectFeishu({
          onUrl: (url, userCode) => {
            if (/^https:\/\//i.test(url)) void shell.openExternal(url);
            send("integration:login-progress", { kind: "lark", url, userCode });
          },
          onStep: text => send("integration:login-progress", { kind: "lark", text }),
        })
        .catch(() => {}) // best-effort：失败不打断主流程，下次触发再试
        .then(() => backend.onlineNotice(app.getVersion()));
    }, 3000);
    app.on("activate", () => BrowserWindow.getAllWindows().length === 0 && createWindow());
  });
  app.on("before-quit", () => backend?.dispose());
  app.on("window-all-closed", () => process.platform !== "darwin" && app.quit());
}
