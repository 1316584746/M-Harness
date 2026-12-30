import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import type { ProgressKind } from "../core/types";
import { CLI_NOT_FOUND_RE, decodeCliText, resolveCommand } from "./cli-check";
import { StreamMerge, collapseRepeatedReply } from "./stream-merge";

/** ACP JSON-RPC 消息（一行一条，禁止内嵌换行） */
type JsonRpcMsg = {
  jsonrpc?: "2.0";
  id?: number | string;
  method?: string;
  params?: any;
  result?: any;
  error?: { code?: number; message?: string; data?: unknown };
};

export type AcpUpdateHandler = (line: string, kind: ProgressKind) => void;

export interface AcpClientOptions {
  command: string;
  args: string[];
  /** 子进程 cwd（通常是仓库根）；session/new 的 cwd 另传绝对路径 */
  cwd?: string;
  env?: Record<string, string>;
  /** 单测注入：替换 spawn */
  spawnFn?: typeof spawn;
  /** initialize / session/new 等短 RPC 的超时（毫秒）；不填默认 30 秒。session/prompt 是整轮请求、不设本地超时 */
  handshakeTimeoutMs?: number;
}

export interface AcpSessionResult {
  sessionId: string;
  /** session/new 返回的 configOptions（若有） */
  configOptions?: any[];
}

/**
 * Agent Client Protocol：本机子进程 + stdio JSON-RPC。
 * 客户端负责 initialize / session/new / session/prompt，并应答 permission 请求。
 */
export class AcpClient {
  private child: ChildProcessWithoutNullStreams | null = null;
  private buf = "";
  private nextId = 1;
  private pending = new Map<number | string, { resolve: (v: any) => void; reject: (e: Error) => void; timer?: NodeJS.Timeout }>();
  private onUpdate: AcpUpdateHandler | undefined;
  private closed = false;
  private stderrChunks: Buffer[] = [];
  private stderrBytes = 0;

  constructor(private readonly opts: AcpClientOptions) {}

  private handshakeTimeoutMs(): number {
    return this.opts.handshakeTimeoutMs ?? 30_000;
  }

  /** 启动子进程并完成 initialize；未登录时会带上 authMethods 提示 */
  async start(signal?: AbortSignal): Promise<{ agentInfo?: any; authMethods?: any[]; agentCapabilities?: any }> {
    if (this.child) throw new Error("ACP 客户端已启动");
    const isWin = process.platform === "win32";
    const spawnFn = this.opts.spawnFn ?? spawn;
    const env = { ...process.env, ...this.opts.env };
    // 不在 PATH 但装在常见目录（如 agy 官方安装位置）时自动定位，用户不用改 PATH 或填绝对路径
    const command = resolveCommand(this.opts.command);
    this.child = isWin
      ? (spawnFn([command, ...this.opts.args].map(quoteWin).join(" "), {
          cwd: this.opts.cwd,
          shell: true,
          windowsHide: true,
          env,
          stdio: ["pipe", "pipe", "pipe"],
        }) as ChildProcessWithoutNullStreams)
      : (spawnFn(command, this.opts.args, {
          cwd: this.opts.cwd,
          env,
          stdio: ["pipe", "pipe", "pipe"],
        }) as ChildProcessWithoutNullStreams);

    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (chunk: string) => this.onStdout(chunk));
    // stderr 是给人看的诊断文本：Windows 上常是 GBK 控制台输出，先攒字节、退出时按整段解码（UTF-8 优先、解不干净回退 GBK），
    // 按块 setEncoding("utf8") 收会把中文报错解成满屏乱码（agy 没装时实际踩到过）
    this.child.stderr.on("data", (chunk: Buffer) => {
      const b = Buffer.from(chunk);
      this.stderrChunks.push(b);
      this.stderrBytes += b.length;
      while (this.stderrBytes > 65_536 && this.stderrChunks.length > 1) this.stderrBytes -= this.stderrChunks.shift()!.length;
    });
    this.child.on("error", e => this.failAll(new Error(`无法启动 ${this.opts.command}：${e.message}（请先安装该命令，或在设置里填绝对路径）`)));
    this.child.on("close", code => {
      this.closed = true;
      const tip = decodeCliText(Buffer.concat(this.stderrChunks)).trim().slice(-400);
      if (CLI_NOT_FOUND_RE.test(tip)) {
        this.failAll(new Error(`找不到命令 ${this.opts.command}（请先安装该命令，或在设置里填绝对路径）`));
        return;
      }
      this.failAll(new Error(`${this.opts.command} 已退出（码 ${code ?? "?"}）${tip ? "：" + tip : ""}`));
    });

    const onAbort = () => this.close();
    signal?.addEventListener("abort", onAbort, { once: true });

    try {
      const init = await this.request("initialize", {
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          // 不挂终端能力：工具由 CLI 自己跑；权限请求我们自动选 Allow
        },
        clientInfo: { name: "m-harness", title: "M-Harness", version: "0.2.64" },
      }, this.handshakeTimeoutMs());
      return {
        agentInfo: init?.agentInfo,
        authMethods: init?.authMethods,
        agentCapabilities: init?.agentCapabilities,
      };
    } catch (e) {
      signal?.removeEventListener("abort", onAbort);
      this.close();
      throw e;
    }
  }

  async newSession(cwdAbs: string, mcpServers: unknown[] = []): Promise<AcpSessionResult> {
    const r = await this.request("session/new", { cwd: cwdAbs, mcpServers }, this.handshakeTimeoutMs());
    const sessionId = String(r?.sessionId ?? "");
    if (!sessionId) throw new Error("ACP session/new 未返回 sessionId");
    return { sessionId, configOptions: Array.isArray(r?.configOptions) ? r.configOptions : undefined };
  }

  /** 尽量把模型设进会话（Antigravity 的 option id 一般是 model） */
  async trySetModel(sessionId: string, model: string): Promise<void> {
    const m = model.trim();
    if (!m) return;
    try {
      await this.request("session/set_config_option", { sessionId, configId: "model", value: m }, this.handshakeTimeoutMs());
      return;
    } catch {
      /* 部分实现用别的方法名 */
    }
    try {
      await this.request("session/set_config_option", { sessionId, id: "model", value: m }, this.handshakeTimeoutMs());
    } catch {
      /* 模型透传失败不挡对话：CLI 用自己的默认模型 */
    }
  }

  async prompt(sessionId: string, text: string, onUpdate?: AcpUpdateHandler): Promise<{ stopReason?: string; text: string }> {
    this.onUpdate = onUpdate;
    const textMerge = new StreamMerge();
    const thinkMerge = new StreamMerge();
    const wrap: AcpUpdateHandler = (line, kind) => {
      if (kind === "tool" || kind === "status" || kind === "error") {
        textMerge.reset();
        thinkMerge.reset();
        onUpdate?.(line, kind);
        return;
      }
      const merged = kind === "thinking" ? thinkMerge.take(line) : textMerge.take(line);
      if (merged) onUpdate?.(merged, kind);
    };
    this.onUpdate = wrap;
    try {
      // 整轮请求不设本地超时（可跑很久）：靠上层 signal（停滞看门狗 / 整轮时限 / 用户停止）触发 close → failAll 拒绝本请求
      const r = await this.request("session/prompt", {
        sessionId,
        prompt: [{ type: "text", text }],
      });
      return { stopReason: r?.stopReason ? String(r.stopReason) : undefined, text: collapseRepeatedReply(textMerge.text) };
    } finally {
      this.onUpdate = undefined;
    }
  }

  cancel(sessionId: string): void {
    if (this.closed || !this.child) return;
    try {
      this.notify("session/cancel", { sessionId });
    } catch {
      /* ignore */
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    const child = this.child;
    this.child = null;
    this.failAll(new Error("ACP 连接已关闭"));
    if (!child) return;
    const isWin = process.platform === "win32";
    try {
      if (isWin && child.pid) spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
      else child.kill("SIGKILL");
    } catch {
      /* ignore */
    }
  }

  get alive(): boolean {
    return !!this.child && !this.closed;
  }

  // ─── transport ───

  private onStdout(chunk: string): void {
    this.buf += chunk;
    for (;;) {
      const i = this.buf.indexOf("\n");
      if (i < 0) break;
      const line = this.buf.slice(0, i).replace(/\r$/, "");
      this.buf = this.buf.slice(i + 1);
      if (!line.trim()) continue;
      let msg: JsonRpcMsg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      this.dispatch(msg);
    }
  }

  private dispatch(msg: JsonRpcMsg): void {
    // 响应
    if (msg.id !== undefined && msg.method === undefined && (msg.result !== undefined || msg.error !== undefined)) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (p.timer) clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(formatAcpError(msg.error)));
      else p.resolve(msg.result);
      return;
    }
    // 服务端请求（需要应答）
    if (msg.method && msg.id !== undefined) {
      void this.handleServerRequest(msg).catch(e => {
        this.respondError(msg.id!, -32603, e instanceof Error ? e.message : String(e));
      });
      return;
    }
    // 通知
    if (msg.method === "session/update") this.handleUpdate(msg.params);
  }

  private async handleServerRequest(msg: JsonRpcMsg): Promise<void> {
    if (msg.method === "session/request_permission") {
      const options: any[] = Array.isArray(msg.params?.options) ? msg.params.options : [];
      const pick =
        options.find(o => /allow/i.test(String(o?.kind ?? ""))) ??
        options.find(o => /allow/i.test(String(o?.name ?? ""))) ??
        options[0];
      if (!pick?.optionId) {
        this.respond(msg.id!, { outcome: { outcome: "cancelled" } });
        return;
      }
      this.respond(msg.id!, { outcome: { outcome: "selected", optionId: pick.optionId } });
      this.onUpdate?.(`已自动允许：${pick.name ?? pick.optionId}`, "status");
      return;
    }
    // 未实现的能力：礼貌拒绝，避免卡住
    this.respondError(msg.id!, -32601, `M-Harness ACP 客户端暂不支持 ${msg.method}`);
  }

  private handleUpdate(params: any): void {
    const u = params?.update ?? params;
    if (!u || typeof u !== "object") return;
    const kind = String(u.sessionUpdate ?? u.type ?? "");
    if (kind === "agent_message_chunk" || kind === "agent_message") {
      const t = contentText(u.content ?? u);
      if (t) this.onUpdate?.(t, "text");
      return;
    }
    if (kind === "agent_thought_chunk" || kind === "agent_thought") {
      const t = contentText(u.content ?? u);
      if (t) this.onUpdate?.(t, "thinking");
      return;
    }
    if (kind === "tool_call" || kind === "tool_call_update") {
      const title = u.title || u.toolName || u.name || u.kind || "工具";
      const status = u.status ? `（${u.status}）` : "";
      this.onUpdate?.(`${title}${status}`, "tool");
      return;
    }
    if (kind === "user_message_chunk") return;
  }

  private request(method: string, params?: unknown, timeoutMs?: number): Promise<any> {
    if (this.closed || !this.child) return Promise.reject(new Error("ACP 未启动或已关闭"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      // 短 RPC（握手 / 建会话 / 设模型）给本地超时：子进程活着却不应答时不等整轮时限（借鉴 Flowship 的逐 RPC 超时）；整轮 prompt 不传 timeoutMs
      const timer =
        timeoutMs && timeoutMs > 0
          ? setTimeout(() => {
              this.pending.delete(id);
              reject(new Error(`connect timeout: ACP ${method}（${Math.round(timeoutMs / 1000)}s 无响应），子进程可能卡死或在等登录`));
            }, timeoutMs)
          : undefined;
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.write({ jsonrpc: "2.0", id, method, params });
      } catch (e) {
        if (timer) clearTimeout(timer);
        this.pending.delete(id);
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    });
  }

  private notify(method: string, params?: unknown): void {
    this.write({ jsonrpc: "2.0", method, params });
  }

  private respond(id: number | string, result: unknown): void {
    this.write({ jsonrpc: "2.0", id, result });
  }

  private respondError(id: number | string, code: number, message: string): void {
    this.write({ jsonrpc: "2.0", id, error: { code, message } });
  }

  private write(msg: object): void {
    if (!this.child?.stdin.writable) throw new Error("ACP stdin 不可写");
    this.child.stdin.write(JSON.stringify(msg) + "\n");
  }

  private failAll(err: Error): void {
    for (const [, p] of this.pending) {
      if (p.timer) clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
  }
}

export function contentText(c: unknown): string {
  if (!c) return "";
  if (typeof c === "string") return c;
  if (Array.isArray(c)) return c.map(contentText).join("");
  if (typeof c === "object") {
    const o = c as Record<string, unknown>;
    if (typeof o.text === "string") return o.text;
    if (o.content !== undefined) return contentText(o.content);
  }
  return "";
}

export function formatAcpError(err: { code?: number; message?: string }): string {
  const msg = String(err?.message ?? "ACP 错误");
  const code = err?.code;
  if (code === -32000 || /auth/i.test(msg)) {
    return `需要先在终端登录 CLI（${msg}）。请运行对应命令登录后再试`;
  }
  return code != null ? `${msg}（${code}）` : msg;
}

function quoteWin(a: string): string {
  if (a !== "" && !/[\s"&|<>^%()]/.test(a)) return a;
  return `"${a.replace(/"/g, '\\"')}"`;
}
