import path from "node:path";
import type { AgentBackend, ProgressKind } from "../core/types";
import { AcpClient, formatAcpError, type AcpClientOptions } from "./acp-client";

export interface AcpAgentOptions {
  id: string;
  command: string;
  args: string[];
  model?: string;
  /** 进度里显示的名称，如 Google Gemini / Google Antigravity */
  label: string;
  env?: Record<string, string>;
  /** 单测注入 */
  spawnFn?: AcpClientOptions["spawnFn"];
  /** 单测注入：每次新建连接时调用，可替换 start/newSession/prompt */
  connect?: (opts: AcpClientOptions) => AcpHandle;
  timeoutMs?: number;
}

type AcpHandle = Pick<AcpClient, "start" | "newSession" | "trySetModel" | "prompt" | "cancel" | "close" | "alive">;

type SessionSlot = {
  client: AcpHandle;
  sessionId: string;
  cwd: string;
  model: string;
};

/**
 * 把 ACP 子进程包装成 AgentBackend。
 * 同一个 sessionKey 复用 ACP 进程与 session；freshSession 则关掉旧的再开。
 */
export function acpAgent(o: AcpAgentOptions): AgentBackend {
  const sessions = new Map<string, SessionSlot>();

  const killSlot = (key: string | undefined) => {
    if (!key) return;
    const s = sessions.get(key);
    if (!s) return;
    sessions.delete(key);
    try {
      s.client.cancel(s.sessionId);
    } catch {
      /* ignore */
    }
    s.client.close();
  };

  return {
    id: o.id,
    async run({ prompt, resumePrompt, sessionKey, freshSession, cwd, signal, onProgress }) {
      const cwdAbs = path.resolve(cwd);
      const model = (o.model ?? "").trim();
      const label = o.label;

      if (freshSession && sessionKey) killSlot(sessionKey);

      let slot = sessionKey && !freshSession ? sessions.get(sessionKey) : undefined;
      // cwd / 模型变了就重开（避免错目录或错模型）
      if (slot && (slot.cwd !== cwdAbs || slot.model !== model || !slot.client.alive)) {
        killSlot(sessionKey);
        slot = undefined;
      }

      const progress = (line: string, kind?: ProgressKind) => onProgress?.(line, kind);

      try {
        if (!slot) {
          progress(`正在启动 ${label}（${o.command} ${o.args.join(" ")}）…`, "status");
          const clientOpts: AcpClientOptions = {
            command: o.command,
            args: o.args,
            cwd: cwdAbs,
            env: o.env,
            spawnFn: o.spawnFn,
          };
          const client = o.connect ? o.connect(clientOpts) : new AcpClient(clientOpts);
          const init = await client.start(signal);
          if (Array.isArray(init.authMethods) && init.authMethods.length) {
            // 有的 CLI 仍允许未登录 initialize，真正 prompt 才报 -32000；这里先提示
            progress(`检测到需要登录：请先在终端完成 ${o.command} 登录`, "status");
          }
          const name = init.agentInfo?.title || init.agentInfo?.name;
          if (name) progress(`已连接 ${name}`, "status");
          const sess = await client.newSession(cwdAbs, []);
          if (model) {
            progress(`设置模型 ${model}…`, "status");
            await client.trySetModel(sess.sessionId, model);
          }
          slot = { client, sessionId: sess.sessionId, cwd: cwdAbs, model };
          if (sessionKey) sessions.set(sessionKey, slot);
        } else {
          progress(`续接 ${label} 会话…`, "status");
        }

        const textIn = slot && sessionKey && resumePrompt && sessions.get(sessionKey) === slot ? resumePrompt : prompt;
        const onAbort = () => {
          try {
            slot?.client.cancel(slot.sessionId);
          } catch {
            /* ignore */
          }
          slot?.client.close();
          if (sessionKey) sessions.delete(sessionKey);
        };
        signal.addEventListener("abort", onAbort, { once: true });

        const timer =
          o.timeoutMs && o.timeoutMs > 0
            ? setTimeout(() => {
                onAbort();
              }, o.timeoutMs)
            : undefined;

        try {
          const r = await slot.client.prompt(slot.sessionId, textIn, (line, kind) => progress(line, kind));
          if (signal.aborted) throw new Error("已中断");
          const out = (r.text || "").trim();
          if (!out && r.stopReason && r.stopReason !== "end_turn") {
            throw new Error(`${label} 结束原因：${r.stopReason}`);
          }
          return { text: out };
        } finally {
          if (timer) clearTimeout(timer);
          signal.removeEventListener("abort", onAbort);
        }
      } catch (e: any) {
        if (sessionKey) {
          // 进程挂了就丢掉，下次新开
          const s = sessions.get(sessionKey);
          if (s && !s.client.alive) sessions.delete(sessionKey);
        }
        if (signal.aborted || /已中断/.test(String(e?.message ?? ""))) throw new Error("已中断");
        const raw = String(e?.message ?? e);
        if (/auth|login|未登录|-32000/i.test(raw)) {
          throw new Error(formatAcpError({ code: -32000, message: raw }));
        }
        throw new Error(raw);
      }
    },
  };
}
