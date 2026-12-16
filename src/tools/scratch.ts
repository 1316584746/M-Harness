import fs from "node:fs";
import path from "node:path";
import { runGit } from "./git";

/**
 * 干活的临时产物（抓飞书文档 / diff 转存 / 解析 JSON 的脚本 / 画图 spec / 测一下留下的东西）：
 * 模型经常用命令行重定向（`>` / `Out-File` / `Set-Content`）往仓库里落这些文件，靠提示词禁不住。
 * 这一轮跑完后按「文件名像临时产物 + 本轮新出现」自动清掉，别再堆在 IDEA 的 Unversioned Files 里。
 *
 * 只认很明显的模式（宁可不删也不误删源码 / 配置）。
 */
const SCRATCH_DIRS = new Set(["_specs", "_spec", "_tmp", "specs_tmp", "patch-tmp", "patch_tmp", ".mhtmp", ".mh-tmp", ".tmp", "tmp", "temp"]);
/** 临时目录名：tmp、tmp_xml、_tmp_patch、patch-tmp、.mhxxx 这类；不包含常见的 spec/ 等源码目录 */
const SCRATCH_DIR_RE = /^(?:tmp|temp|scratch|tmp[._-][\w.-]*|temp[._-][\w.-]*|_tmp[\w.-]*|_specs?|patch[-_.]?tmp|\.mh[\w.-]*)$/i;
const SCRATCH_EXT = new Set(["", ".txt", ".json", ".xml", ".ps1", ".log", ".diff", ".patch", ".tmp", ".bak", ".out", ".err", ".js", ".mjs", ".cjs", ".sh", ".py", ".bat", ".cmd"]);
const SCRATCH_NAME = /^(?:\d+|_|\.|~|`|tmp|temp|out|diff|bak|outline|measure|flow|full|spec|ch\d|lark|patch)/i;

const isScratchDir = (s: string): boolean => SCRATCH_DIRS.has(s.toLowerCase()) || SCRATCH_DIR_RE.test(s);

/** 看相对路径 / 文件名，判断它像不像临时产物 */
export function isScratchPath(rel: string): boolean {
  const p = rel.replace(/\\/g, "/").replace(/^\.\//, "").trim();
  if (!p) return false;
  const segs = p.split("/").filter(Boolean);
  if (!segs.length) return false;
  if (segs.slice(0, -1).some(isScratchDir)) return true;
  if (segs.length > 1) return false; // 子目录里的文件（源码 / 资源）不动
  const name = segs[0]!;
  if (name.toLowerCase() === "n") return true; // 单字符空文件（重定向手误）
  if (name.length <= 2) return true; // 单/双字符的怪名字（如 `n）：只能是谁重定向写残的
  const ext = path.extname(name).toLowerCase();
  if (!SCRATCH_EXT.has(ext)) return false;
  return SCRATCH_NAME.test(name);
}

/** 删完文件后，把变空的临时目录也删掉（_specs 之类）；不删仓库根、不删有东西的目录 */
function pruneEmptyDirs(root: string, relFile: string): void {
  const rootAbs = path.resolve(root);
  let dir = path.dirname(path.resolve(rootAbs, relFile));
  while (dir && dir !== rootAbs && dir.startsWith(rootAbs + path.sep)) {
    const base = path.basename(dir);
    if (!isScratchDir(base) && !SCRATCH_NAME.test(base)) break;
    try {
      if (fs.readdirSync(dir).length) break;
      fs.rmdirSync(dir);
    } catch {
      break;
    }
    dir = path.dirname(dir);
  }
}

/**
 * 清掉「本轮新产生的未跟踪临时产物」：只看 mtime >= sinceMs 的（本轮写出来的）未跟踪文件，
 * 免得把用户自己以前的文件删了。返回被删掉的相对路径列表。
 */
export async function sweepScratch(root: string, sinceMs: number, signal?: AbortSignal): Promise<string[]> {
  const rootAbs = path.resolve(root);
  const r = await runGit(["ls-files", "-z", "--others", "--exclude-standard"], rootAbs, signal, 20);
  if (r.code !== 0 || !r.out) return [];
  const removed: string[] = [];
  for (const rel of r.out.split("\0")) {
    if (!rel) continue;
    if (!isScratchPath(rel)) continue;
    const abs = path.resolve(rootAbs, rel);
    if (!abs.startsWith(rootAbs + path.sep)) continue;
    let st: fs.Stats;
    try {
      st = fs.statSync(abs);
    } catch {
      continue;
    }
    if (!st.isFile()) continue;
    if (st.mtimeMs + 500 < sinceMs) continue; // 本轮之前就有的不动
    try {
      fs.rmSync(abs, { force: true });
      removed.push(rel);
      pruneEmptyDirs(rootAbs, rel);
    } catch {
      /* 删不掉就算了（可能被别的程序占着） */
    }
  }
  return removed;
}
