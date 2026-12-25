import fs from "node:fs";
import path from "node:path";

/** 每次运行改动的 diff 正文存在数据目录的 run-changes 下（一次运行一个文件）；界面只存摘要，鼠标放上去才来取正文 */
const KEEP_MS = 30 * 24 * 3600_000;
const safe = (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, "_");

export interface RunChangesDoc {
  /** 这次快照所在的 git 仓库根（改动列表点文件时拼绝对路径；多仓时为主仓根，仅作旧记录兜底） */
  root?: string;
  /** 展示路径 → 绝对路径（多仓时定位具体仓库用；旧记录没有，界面退回 root 拼相对路径） */
  files?: Record<string, string>;
  patches: Record<string, string>;
}

/** 读出整份文档；兼容旧格式（整文件就是 path→patch 的扁平对象） */
export function readRunChanges(dir: string, runId: string): RunChangesDoc {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(dir, `${safe(runId)}.json`), "utf8")) as Record<string, unknown>;
    if (j && typeof j === "object" && j.patches && typeof j.patches === "object" && !Array.isArray(j.patches)) {
      const files =
        j.files && typeof j.files === "object" && !Array.isArray(j.files)
          ? Object.fromEntries(Object.entries(j.files as Record<string, unknown>).filter(([, v]) => typeof v === "string") as Array<[string, string]>)
          : undefined;
      return {
        ...(typeof j.root === "string" ? { root: j.root } : {}),
        ...(files && Object.keys(files).length ? { files } : {}),
        patches: Object.fromEntries(Object.entries(j.patches as Record<string, unknown>).filter(([, v]) => typeof v === "string") as Array<[string, string]>),
      };
    }
    // 旧格式：顶层就是 patches
    const patches: Record<string, string> = {};
    for (const [k, v] of Object.entries(j ?? {})) if (typeof v === "string" && k !== "root") patches[k] = v;
    return { patches };
  } catch {
    return { patches: {} };
  }
}

export function saveRunChanges(dir: string, runId: string, patches: Record<string, string>, root?: string, files?: Record<string, string>): void {
  if (!runId || (!Object.keys(patches).length && !Object.keys(files ?? {}).length)) return;
  fs.mkdirSync(dir, { recursive: true });
  const doc: RunChangesDoc = { ...(root ? { root } : {}), ...(files && Object.keys(files).length ? { files } : {}), patches };
  fs.writeFileSync(path.join(dir, `${safe(runId)}.json`), JSON.stringify(doc));
  // 顺手清掉 30 天前的
  const now = Date.now();
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f);
    try {
      if (now - fs.statSync(p).mtimeMs > KEEP_MS) fs.rmSync(p, { force: true });
    } catch {
      /* 别的进程刚删了 */
    }
  }
}

/** 取某次运行里某个文件的 diff 正文；没有（过期 / 太长没存）返回空串 */
export function readRunPatch(dir: string, runId: string, file: string): string {
  const v = readRunChanges(dir, runId).patches[file];
  return typeof v === "string" ? v : "";
}

/** 这次运行的仓库根目录（没有 / 旧数据返回空） */
export function readRunRoot(dir: string, runId: string): string {
  return readRunChanges(dir, runId).root ?? "";
}

/** 改动文件展示路径对应的绝对路径（多仓记录用；旧记录没有就返回空，界面退回 root 拼相对路径） */
export function readRunFileAbs(dir: string, runId: string, file: string): string {
  const v = readRunChanges(dir, runId).files?.[file];
  return typeof v === "string" ? v : "";
}
