/**
 * IDE 元数据（无 Node API）：渲染进程设置页、主进程启动逻辑共用。
 * 带 fs/spawn 的打开逻辑在 ide.ts。
 */

export type IdeId = "idea" | "pycharm" | "webstorm" | "cursor" | "vscode";

export const IDE_OPTIONS: Array<{ id: IdeId; label: string }> = [
  { id: "idea", label: "IntelliJ IDEA" },
  { id: "pycharm", label: "PyCharm" },
  { id: "webstorm", label: "WebStorm" },
  { id: "cursor", label: "Cursor" },
  { id: "vscode", label: "VS Code" },
];

export type IdeDef = {
  family: "jetbrains" | "vscode";
  pathBins: string[];
  winExe: string[];
  winDirPrefix?: string;
  toolboxScript?: string;
  macApps?: string[];
  winProgramDirs?: string[];
};

export const IDE_DEFS: Record<IdeId, IdeDef> = {
  idea: { family: "jetbrains", pathBins: ["idea64", "idea"], winExe: ["idea64.exe", "idea.bat", "idea.exe"], winDirPrefix: "IntelliJ IDEA", toolboxScript: "idea", macApps: ["IntelliJ IDEA.app", "IntelliJ IDEA CE.app"] },
  pycharm: { family: "jetbrains", pathBins: ["pycharm64", "pycharm"], winExe: ["pycharm64.exe", "pycharm.bat"], winDirPrefix: "PyCharm", toolboxScript: "pycharm", macApps: ["PyCharm.app"] },
  webstorm: { family: "jetbrains", pathBins: ["webstorm64", "webstorm"], winExe: ["webstorm64.exe", "webstorm.bat"], winDirPrefix: "WebStorm", toolboxScript: "webstorm", macApps: ["WebStorm.app"] },
  cursor: { family: "vscode", pathBins: ["cursor"], winExe: ["Cursor.exe"], winProgramDirs: ["cursor", "Cursor"], macApps: ["Cursor.app"] },
  vscode: { family: "vscode", pathBins: ["code"], winExe: ["Code.exe"], winProgramDirs: ["Microsoft VS Code"], macApps: ["Visual Studio Code.app"] },
};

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
