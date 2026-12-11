import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

/**
 * 用本机 IDE 打开目录 / 文件（可选跳到行号）。
 * 任务独立工作区已经检出了开发分支：直接把那个目录交给 IDE，不必再在原来的仓库窗口里切分支
 * （Git 同一时刻只允许一个工作区停在同一个分支上，原窗口切不过去是正常的）。
 */

export type IdeId = "idea" | "pycharm" | "webstorm" | "cursor" | "vscode";

export interface IdeLaunch {
  ok: boolean;
  bin?: string;
  ide?: IdeId;
  error?: string;
}

const win = process.platform === "win32";

export const IDE_OPTIONS: Array<{ id: IdeId; label: string }> = [
  { id: "idea", label: "IntelliJ IDEA" },
  { id: "pycharm", label: "PyCharm" },
  { id: "webstorm", label: "WebStorm" },
  { id: "cursor", label: "Cursor" },
  { id: "vscode", label: "VS Code" },
];

type IdeDef = {
  family: "jetbrains" | "vscode";
  pathBins: string[];
  winExe: string[];
  winDirPrefix?: string;
  toolboxScript?: string;
  macApps?: string[];
  winProgramDirs?: string[];
};

const IDE_DEFS: Record<IdeId, IdeDef> = {
  idea: { family: "jetbrains", pathBins: ["idea64", "idea"], winExe: ["idea64.exe", "idea.bat", "idea.exe"], winDirPrefix: "IntelliJ IDEA", toolboxScript: "idea", macApps: ["IntelliJ IDEA.app", "IntelliJ IDEA CE.app"] },
  pycharm: { family: "jetbrains", pathBins: ["pycharm64", "pycharm"], winExe: ["pycharm64.exe", "pycharm.bat"], winDirPrefix: "PyCharm", toolboxScript: "pycharm", macApps: ["PyCharm.app"] },
  webstorm: { family: "jetbrains", pathBins: ["webstorm64", "webstorm"], winExe: ["webstorm64.exe", "webstorm.bat"], winDirPrefix: "WebStorm", toolboxScript: "webstorm", macApps: ["WebStorm.app"] },
  cursor: { family: "vscode", pathBins: ["cursor"], winExe: ["Cursor.exe"], winProgramDirs: ["cursor", "Cursor"], macApps: ["Cursor.app"] },
  vscode: { family: "vscode", pathBins: ["code"], winExe: ["Code.exe"], winProgramDirs: ["Microsoft VS Code"], macApps: ["Visual Studio Code.app"] },
};

function exists(p: string): boolean {
  try {
    return fs.existsSync(p);
  } catch {
    return false;
  }
}

/** PATH 里找得到的第一个（自己扫目录，不依赖 where / which） */
export function whichOnPath(name: string, envPath = process.env.PATH ?? ""): string | undefined {
  const names = win && !path.extname(name) ? [`${name}.exe`, `${name}.bat`, `${name}.cmd`, name] : [name];
  for (const dir of envPath.split(path.delimiter).filter(Boolean)) {
    for (const n of names) {
      const p = path.join(dir, n);
      if (exists(p)) return p;
    }
  }
  return undefined;
}

/** 常见安装位置（按 IDE 细分；也导出一个合并列表给旧测试）。platform 可注入，方便 Linux CI 测 Windows 路径规则 */
export function candidateIdeBins(
  home = os.homedir(),
  programFiles = process.env["ProgramFiles"] ?? "C:\\Program Files",
  localAppData = process.env.LOCALAPPDATA ?? "",
  ide?: IdeId,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const ids = ide ? [ide] : (Object.keys(IDE_DEFS) as IdeId[]);
  const out: string[] = [];
  for (const id of ids) {
    const d = IDE_DEFS[id];
    if (platform === "win32") {
      for (const root of [programFiles, process.env["ProgramFiles(x86)"] ?? ""].filter(Boolean)) {
        try {
          if (d.winDirPrefix) {
            for (const name of fs.readdirSync(root).filter(n => n.startsWith(d.winDirPrefix!))) {
              for (const b of d.winExe) out.push(path.join(root, name, "bin", b));
            }
          }
          for (const dir of d.winProgramDirs ?? []) {
            for (const b of d.winExe) {
              out.push(path.join(root, dir, b));
              if (localAppData) out.push(path.join(localAppData, "Programs", dir, b));
            }
          }
        } catch {
          /* ignore */
        }
      }
      if (localAppData && d.toolboxScript) {
        out.push(path.join(localAppData, "JetBrains", "Toolbox", "scripts", `${d.toolboxScript}.cmd`));
        out.push(path.join(localAppData, "JetBrains", "Toolbox", "scripts", `${d.toolboxScript}.bat`));
      }
    } else if (platform === "darwin") {
      for (const app of d.macApps ?? []) {
        out.push(`/Applications/${app}/Contents/MacOS/${d.pathBins[0]}`);
        out.push(`/Applications/${app}/Contents/Resources/app/bin/${d.pathBins[0]}`);
      }
    }
  }
  void home;
  return out;
}

export function findIdeById(ide: IdeId, opts: { pathEnv?: string; programFiles?: string; localAppData?: string; extra?: string[] } = {}): string | undefined {
  const d = IDE_DEFS[ide];
  for (const name of d.pathBins) {
    const hit = whichOnPath(name, opts.pathEnv ?? process.env.PATH ?? "");
    if (hit) return hit;
  }
  for (const p of [...(opts.extra ?? []), ...candidateIdeBins(undefined, opts.programFiles, opts.localAppData, ide)]) {
    if (exists(p)) return p;
  }
  return undefined;
}

/** 兼容旧调用：不指定 IDE 时按 idea → pycharm → webstorm → cursor → vscode 找 */
export function findIde(opts: { pathEnv?: string; programFiles?: string; localAppData?: string; extra?: string[] } = {}): string | undefined {
  for (const id of ["idea", "pycharm", "webstorm", "cursor", "vscode"] as IdeId[]) {
    const hit = findIdeById(id, opts);
    if (hit) return hit;
  }
  return undefined;
}

/** 各厂商打开文件 / 目录的参数（对齐 Flowship） */
export function ideArgs(ide: IdeId, target: string, line?: number): string[] {
  const family = IDE_DEFS[ide].family;
  if (family === "vscode") {
    if (line && line > 0) return ["-g", "--", `${target}:${line}`];
    return ["-n", "--", target];
  }
  if (line && line > 0) return ["--line", String(line), target];
  return [target];
}

export function parseIdeId(v: unknown): IdeId | undefined {
  return typeof v === "string" && v in IDE_DEFS ? (v as IdeId) : undefined;
}

/**
 * 用 IDE 打开目录或文件。spawn 成功即 ok。
 * ide 不传时：优先用 preferred，再按默认顺序找得到的第一个。
 */
export function openInIde(
  target: string,
  opts: {
    ide?: IdeId;
    preferred?: IdeId;
    line?: number;
    find?: () => string | undefined;
    spawn?: (bin: string, args: string[]) => void;
  } = {},
): IdeLaunch {
  const abs = path.resolve(target);
  if (!exists(abs)) return { ok: false, error: "路径不存在" };
  const want = opts.ide ?? opts.preferred;
  let ide: IdeId | undefined = want;
  // 测试可注入 find；一旦注入就不再扫本机，找不到就按「没装」处理
  let bin: string | undefined;
  if (opts.find) bin = opts.find();
  else if (want) {
    bin = findIdeById(want);
    if (!bin) return { ok: false, ide: want, error: `本机没找到 ${IDE_OPTIONS.find(o => o.id === want)?.label ?? want}。装好后把它的命令行加到 PATH，或用 Toolbox 装「命令行启动脚本」` };
  } else {
    for (const id of ["idea", "pycharm", "webstorm", "cursor", "vscode"] as IdeId[]) {
      bin = findIdeById(id);
      if (bin) {
        ide = id;
        break;
      }
    }
  }
  if (!bin) return { ok: false, ide, error: "本机没找到可用的 IDE（IDEA / PyCharm / WebStorm / Cursor / VS Code）" };
  ide = ide ?? want ?? "idea";
  try {
    (opts.spawn ?? defaultSpawn)(bin!, ideArgs(ide, abs, opts.line));
    return { ok: true, bin, ide };
  } catch (e) {
    return { ok: false, bin, ide, error: e instanceof Error ? e.message : String(e) };
  }
}

function defaultSpawn(bin: string, args: string[]) {
  const child = spawn(bin, args, { detached: true, stdio: "ignore", windowsHide: true, shell: win && /\.(cmd|bat)$/i.test(bin) });
  child.unref();
}
