import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/** 「命令不存在」的输出特征：Windows cmd 的中文/英文报错与 POSIX shell 的报错（解码后匹配，原文乱码时匹配不上） */
export const CLI_NOT_FOUND_RE = /不是内部或外部命令|not recognized as an internal or external command|command not found|no such file/i;

/**
 * 把一坨 CLI 输出字节解成完整干净文本（保留换行）：
 * 先攒齐全部字节再按 UTF-8 解（按块解会把跨块的汉字切成乱码）；解出替换字说明多半是
 * Windows 控制台的 GBK 输出，再按 GBK 重解一遍择优；两种都解不干净（替换字占比过高）返回空串，
 * 调用方改用通用文案，绝不把乱码拼进界面。顺带剥掉 ANSI 颜色码和控制字符。
 */
export function decodeCliText(buf: Buffer): string {
  const decode = (label: string): string => {
    try {
      return new TextDecoder(label).decode(buf);
    } catch {
      return buf.toString("utf8");
    }
  };
  // 可疑字符：替换字 + 私有区字符（GBK 对非法字节常解出私有区怪字，光看替换字会漏检）
  const badCount = (t: string) => (t.match(/\uFFFD/g)?.length ?? 0) + (t.match(/[\uE000-\uF8FF]/g)?.length ?? 0);
  let best = decode("utf-8");
  let bestBad = badCount(best);
  if (bestBad > 0) {
    const gbk = decode("gbk");
    const gbkBad = badCount(gbk);
    if (gbkBad < bestBad) {
      best = gbk;
      bestBad = gbkBad;
    }
  }
  if (bestBad > Math.max(2, best.length * 0.1)) return "";
  return best
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "")
    .replace(/[\uFFFD\uE000-\uF8FF]/g, "")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "");
}

/** 把 CLI 输出字节解成一行干净文本（给「已检测到 agy（…）」那类界面文案用） */
export function decodeCliOutput(buf: Buffer): string {
  return decodeCliText(buf).split(/\r?\n/).map(s => s.trim()).find(Boolean)?.slice(0, 120) ?? "";
}

/** 探测本机是否能启动某个命令（--version / --help），给 Google ACP 类型用 */
export async function checkCliCommand(command: string, timeoutMs = 8_000): Promise<{ ok: boolean; detail?: string; error?: string }> {
  const cmd = (command || "").trim();
  if (!cmd) return { ok: false, error: "未指定命令" };
  const isWin = process.platform === "win32";
  return new Promise(resolve => {
    let settled = false;
    const done = (r: { ok: boolean; detail?: string; error?: string }) => {
      if (settled) return;
      settled = true;
      resolve(r);
    };
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    const child = isWin
      ? spawn(`"${cmd.replace(/"/g, "")}" --version`, { shell: true, windowsHide: true })
      : spawn(cmd, ["--version"], { windowsHide: true });
    const timer = setTimeout(() => {
      try {
        if (isWin && child.pid) spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
        else child.kill("SIGKILL");
      } catch {
        /* ignore */
      }
      done({ ok: false, error: `检测 ${cmd} 超时` });
    }, timeoutMs);
    child.stdout?.on("data", (b: Buffer) => outChunks.push(Buffer.from(b)));
    child.stderr?.on("data", (b: Buffer) => errChunks.push(Buffer.from(b)));
    child.on("error", (e: Error) => {
      clearTimeout(timer);
      done({ ok: false, error: `找不到命令 ${cmd}：${e.message}。请安装并保证在 PATH 中，或在设置里填绝对路径` });
    });
    child.on("close", code => {
      clearTimeout(timer);
      const text = decodeCliOutput(Buffer.concat(outChunks)) || decodeCliOutput(Buffer.concat(errChunks));
      // Windows 经 cmd 垫片启动时，命令不存在会往 stderr 打「不是内部或外部命令」并以非 0 退出——
      // 不能把这句报错当版本输出误判成「可启动」（codex 没装时实际踩到过）
      const notFound = CLI_NOT_FOUND_RE.test(text);
      if (!notFound && (code === 0 || text)) done({ ok: true, detail: text || `${cmd} 可用` });
      else if (notFound) done({ ok: false, error: `找不到命令 ${cmd}。请安装并保证在 PATH 中，或在设置里填绝对路径` });
      else done({ ok: false, error: `${cmd} 退出码 ${code}。请确认已安装，并在终端登录过一次` });
    });
  });
}

/** 跑一次短命令拿退出码和首行输出（给 `agy login --status` 这类登录态检查用）；起不来返回 undefined */
export async function runCliOnce(
  command: string,
  args: string[],
  timeoutMs = 8_000,
): Promise<{ code: number | null; text: string } | undefined> {
  const cmd = (command || "").trim();
  if (!cmd) return undefined;
  const isWin = process.platform === "win32";
  return new Promise(resolve => {
    let settled = false;
    const done = (r: { code: number | null; text: string } | undefined) => {
      if (!settled) {
        settled = true;
        resolve(r);
      }
    };
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    const child = isWin
      ? spawn([`"${cmd.replace(/"/g, "")}"`, ...args].join(" "), { shell: true, windowsHide: true })
      : spawn(cmd, args, { windowsHide: true });
    const timer = setTimeout(() => {
      try {
        if (isWin && child.pid) spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
        else child.kill("SIGKILL");
      } catch {
        /* ignore */
      }
      done(undefined);
    }, timeoutMs);
    child.stdout?.on("data", (b: Buffer) => outChunks.push(Buffer.from(b)));
    child.stderr?.on("data", (b: Buffer) => errChunks.push(Buffer.from(b)));
    child.on("error", () => {
      clearTimeout(timer);
      done(undefined);
    });
    child.on("close", code => {
      clearTimeout(timer);
      const text = decodeCliOutput(Buffer.concat(outChunks)) || decodeCliOutput(Buffer.concat(errChunks));
      done({ code, text });
    });
  });
}

/**
 * 同步判断命令找不找得到（给提供方可用性判定用，不执行）：带路径分隔符按文件查（相对路径按 cwd 解析），
 * 裸命令名按 PATH 查（Windows 补 PATHEXT 后缀，如 codex.cmd）。预置条目配置齐全不代表本机真装了，
 * 不查这层的话没装的 codex 也会被当成可用。
 */
export function commandExists(command: string, cwd = process.cwd()): boolean {
  const cmd = (command || "").trim().replace(/^"|"$/g, "");
  if (!cmd) return false;
  const exts = process.platform === "win32" ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT;.PS1").split(";").filter(Boolean) : [""];
  const isFile = (p: string) => {
    try {
      return fs.statSync(p).isFile();
    } catch {
      return false;
    }
  };
  const hit = (p: string) => isFile(p) || exts.some(e => !!e && isFile(p + e));
  if (/[\\/]/.test(cmd)) return hit(path.isAbsolute(cmd) ? cmd : path.resolve(cwd, cmd));
  return (process.env.PATH ?? "").split(path.delimiter).filter(Boolean).some(d => hit(path.join(d, cmd)));
}

/** agy 登录状态：`agy login --status` 退出码 0 = 已登录。没有该子命令的旧版本会非 0 退出，所以只认 0 */
export async function checkAgyLogin(command: string): Promise<boolean> {
  const r = await runCliOnce(command, ["login", "--status"]);
  return r?.code === 0;
}
