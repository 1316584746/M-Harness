import fs from "node:fs";
import path from "node:path";

/**
 * 把用户/模型给的路径解析到沙箱根目录之内。
 * - 相对路径相对于 root；
 * - 用 realpath 解析已存在的最近祖先，防止符号链接/junction 逃逸；
 * - Windows 下大小写不敏感比较。
 */
export function resolveInside(root: string, p: string): string {
  return resolveInsideAny([root], p);
}

/**
 * 多根版：路径必须落在任一根之内（任务多仓时每个隔离工作区都是一根）。
 * 相对路径仍以第一个根为基（主工作区）；绝对路径、或用 ../ 逃到兄弟根的路径按目标是否落在任一根内判定。
 */
export function resolveInsideAny(roots: string[], p: string): string {
  const rootReals = roots.filter(Boolean).map(r => realpathSafe(path.resolve(r)));
  if (!rootReals.length) throw new Error(`路径越界：${p} 没有可用的沙箱根目录`);
  const abs = path.resolve(rootReals[0], p);

  // 找到最近的已存在祖先并取 realpath，再拼回不存在的部分
  let existing = abs;
  const rest: string[] = [];
  while (!fs.existsSync(existing)) {
    const parent = path.dirname(existing);
    if (parent === existing) break;
    rest.unshift(path.basename(existing));
    existing = parent;
  }
  const real = path.join(realpathSafe(existing), ...rest);

  if (!rootReals.some(r => isInside(r, real))) {
    throw new Error(`路径越界：${p} 不在沙箱目录 ${rootReals.join("、")} 之内`);
  }
  return real;
}

export function isInside(root: string, target: string): boolean {
  const norm = (s: string) => (process.platform === "win32" ? s.toLowerCase() : s);
  const rel = path.relative(norm(root), norm(target));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function realpathSafe(p: string): string {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return p;
  }
}
