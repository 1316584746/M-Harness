import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import type { AgentBackend } from "../core/types";
import { CLI_NOT_FOUND_RE, decodeCliText, resolveCommand } from "./cli-check";

export interface CliAgentOptions {
  id: string;
  command: string;
  /** 参数模板；arg 模式下用 {prompt} 占位 */
  args: string[];
  /** 提示词传递方式：arg=命令行参数 / stdin=标准输入 / file=写临时文件并让 agent 去读 */
  promptVia: "arg" | "stdin" | "file";
  env?: Record<string, string>;
  /** 单次运行超时（毫秒），默认 10 分钟 */
  timeoutMs?: number;
}

/** 常见 CLI Agent 的预设，可在配置里用同名 preset 引用并覆盖 */
export const CLI_PRESETS: Record<string, Omit<CliAgentOptions, "id">> = {
  // OpenAI Codex CLI：`codex exec` 非交互模式，提示词走 stdin
  codex: { command: "codex", args: ["exec", "--skip-git-repo-check", "-"], promptVia: "stdin" },
  // Cursor Agent CLI：`cursor-agent -p "<prompt>"` 无头模式
  "cursor-cli": { command: "cursor-agent", args: ["-p", "{prompt}"], promptVia: "arg" },
  // Claude Code：`claude -p` 非交互，提示词走 stdin
  "claude-code": { command: "claude", args: ["-p"], promptVia: "stdin" },
  // Google Antigravity CLI：`agy -p "<prompt>"` 无头模式（需本机装好 agy 并在终端 `agy login` 用 Google 账号登录过一次）
  antigravity: { command: "agy", args: ["-p", "{prompt}"], promptVia: "arg" },
};

/** 把任意 CLI Agent 包装成 AgentBackend：harness 只负责启动、观测、超时、中断 */
export function cliAgent(o: CliAgentOptions): AgentBackend {
  return {
    id: o.id,
    run({ prompt, cwd, signal, onProgress }) {
      const isWin = process.platform === "win32";
      // Windows 下 .cmd 垫片必须经 shell 启动；此时命令行参数里放用户内容有注入风险，降级为 file 模式
      const via = o.promptVia === "arg" && isWin ? "file" : o.promptVia;

      let args = [...o.args];
      if (via === "file") {
        const dir = path.join(cwd, ".harness", "prompts");
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, `${Date.now()}-${Math.random().toString(36).slice(2, 6)}.md`);
        fs.writeFileSync(file, prompt, "utf8");
        const instruction = `请完整阅读并执行文件 ${file} 中的任务说明，完成后直接输出最终结果。`;
        args = args.map(a => a.replace("{prompt}", instruction));
      } else if (via === "arg") {
        args = args.map(a => a.replace("{prompt}", prompt));
      }

      return new Promise((resolve, reject) => {
        // 不在 PATH 但装在常见安装目录（如 agy）时自动定位；错误文案仍用原命令名
        const command = resolveCommand(o.command);
        const child = isWin
          ? spawn([command, ...args].map(quoteWin).join(" "), { cwd, shell: true, windowsHide: true, env: { ...process.env, ...o.env } })
          : spawn(command, args, { cwd, env: { ...process.env, ...o.env } });

        let out = "";
        const errChunks: Buffer[] = [];
        // 输出先按字节攒、按行切开再整行解码：按块 toString("utf8") 会把跨块汉字切成乱码，
        // Windows 控制台的 GBK 输出也要靠整段择优解码（decodeCliText）；换行字节在 UTF-8/GBK 里都不会混进多字节字符内部，按字节切行安全
        let pendingOut: Buffer = Buffer.alloc(0);
        let pendingErr: Buffer = Buffer.alloc(0);
        const drainLines = (buf: Buffer, emit: (s: string) => void): Buffer => {
          let rest = buf;
          for (;;) {
            const i = rest.indexOf(0x0a);
            if (i < 0) break;
            emit(decodeCliText(rest.subarray(0, i + 1)));
            rest = rest.subarray(i + 1);
          }
          return Buffer.from(rest);
        };
        child.stdout.on("data", (b: Buffer) => {
          pendingOut = drainLines(Buffer.concat([pendingOut, b]), s => {
            out += s;
            if (s.trim()) onProgress?.(s.trim(), "text");
          });
        });
        child.stderr.on("data", (b: Buffer) => {
          errChunks.push(Buffer.from(b));
          pendingErr = drainLines(Buffer.concat([pendingErr, b]), s => {
            if (s.trim()) onProgress?.(s.trim(), "status");
          });
        });
        onProgress?.(`已启动 ${o.command}，等待输出…`, "status");

        const kill = () => {
          if (isWin && child.pid) spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
          else child.kill("SIGKILL");
        };
        const timer = setTimeout(kill, o.timeoutMs ?? 600_000);
        const onAbort = () => kill();
        signal.addEventListener("abort", onAbort, { once: true });

        child.on("error", e => {
          clearTimeout(timer);
          reject(new Error(`无法启动 ${o.command}：${e.message}（请先安装该命令，或在设置里填绝对路径）`));
        });
        child.on("close", code => {
          clearTimeout(timer);
          signal.removeEventListener("abort", onAbort);
          if (pendingOut.length) {
            const s = decodeCliText(pendingOut);
            out += s;
            if (s.trim()) onProgress?.(s.trim(), "text");
          }
          if (pendingErr.length) {
            const s = decodeCliText(pendingErr);
            if (s.trim()) onProgress?.(s.trim(), "status");
          }
          if (signal.aborted) return reject(new Error("已中断"));
          if (code !== 0) {
            const detail = decodeCliText(Buffer.concat(errChunks)).trim() || out.trim();
            if (CLI_NOT_FOUND_RE.test(detail)) return reject(new Error(`找不到命令 ${o.command}（请先安装该命令，或填绝对路径）`));
            return reject(new Error(`${o.command} 退出码 ${code}：${detail.slice(-500)}`));
          }
          resolve({ text: out.trim() });
        });

        if (via === "stdin") child.stdin.end(prompt, "utf8");
        else child.stdin.end();
      });
    },
  };
}

function quoteWin(a: string): string {
  if (a !== "" && !/[\s"&|<>^%()]/.test(a)) return a;
  return `"${a.replace(/"/g, '\\"')}"`;
}
