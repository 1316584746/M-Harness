import cp from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { promisify } from "node:util";

/**
 * Windows 上，桌面应用（没有控制台）起子进程时，Node 默认会给每个子进程弹一个黑色控制台窗口，跑得快的命令就是「一闪而过」。
 * 我们自己的代码都带了 windowsHide，但 Cursor SDK、插件、第三方包里的 spawn / exec 不一定带。
 * 这里在主进程最开头把 child_process 的几个入口包一层：调用方没明确写 windowsHide 就默认 true；写了的（包括 false）尊重它。
 * 非 Windows 平台什么都不做。
 */

type Fn = (...a: unknown[]) => unknown;

/** 给一次调用的参数补上 windowsHide:true（调用方自己写了就不动） */
export function withHide(args: unknown[]): unknown[] {
  const a = [...args];
  const i = a.findIndex((x, k) => k > 0 && x !== null && typeof x === "object" && !Array.isArray(x));
  if (i > 0) {
    const o = a[i] as { windowsHide?: boolean };
    if (o.windowsHide === undefined) a[i] = { ...o, windowsHide: true };
    return a;
  }
  const cb = a.findIndex((x, k) => k > 0 && typeof x === "function");
  if (cb > 0) a.splice(cb, 0, { windowsHide: true });
  else a.push({ windowsHide: true });
  return a;
}

let done = false;

export function hideChildWindows(): void {
  if (process.platform !== "win32" || done) return;
  done = true;
  const mod = cp as unknown as Record<string, Fn>;
  for (const name of ["spawn", "spawnSync", "execFile", "execFileSync", "exec", "execSync", "fork"]) {
    const orig = mod[name];
    if (typeof orig !== "function") continue;
    const wrapped = function (this: unknown, ...a: unknown[]) {
      return orig.apply(this, withHide(a));
    } as Fn;
    // exec / execFile 的 promisify 返回 { stdout, stderr }：包一层后要自己补上
    if (name === "exec" || name === "execFile") {
      Object.defineProperty(wrapped, promisify.custom, {
        value: (...a: unknown[]) =>
          new Promise((resolve, reject) => {
            wrapped(...a, (err: (Error & { stdout?: string; stderr?: string }) | null, stdout: string, stderr: string) => {
              if (err) reject(Object.assign(err, { stdout, stderr }));
              else resolve({ stdout, stderr });
            });
          }),
      });
    }
    Object.defineProperty(wrapped, "name", { value: name });
    mod[name] = wrapped;
  }
  // 用 ESM 方式 import { spawn } from "node:child_process" 的模块（比如 SDK 的 esm 版）也要看到新函数
  syncBuiltinESMExports();
}
