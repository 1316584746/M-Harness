import { spawn } from "node:child_process";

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
    let out = "";
    let err = "";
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
    child.stdout?.on("data", (b: Buffer) => (out += b.toString("utf8")));
    child.stderr?.on("data", (b: Buffer) => (err += b.toString("utf8")));
    child.on("error", (e: Error) => {
      clearTimeout(timer);
      done({ ok: false, error: `找不到命令 ${cmd}：${e.message}。请安装并保证在 PATH 中，或在设置里填绝对路径` });
    });
    child.on("close", code => {
      clearTimeout(timer);
      const text = (out || err).trim().split(/\r?\n/)[0]?.slice(0, 120) || "";
      if (code === 0 || text) done({ ok: true, detail: text || `${cmd} 可用` });
      else done({ ok: false, error: `${cmd} 退出码 ${code}。请确认已安装，并在终端登录过一次` });
    });
  });
}
