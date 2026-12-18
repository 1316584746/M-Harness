import type { AgentBackend } from "../core/types";
import { acpAgent } from "./acp-agent";

export interface GoogleAntigravityOptions {
  id: string;
  /** 底层模型：不填用 gemini-4-hydrogen */
  model?: string;
  /** 可执行文件，默认 agy */
  command?: string;
  /** ACP 参数，默认 ["acp"]；可加 --process-per-session / --agent xxx */
  args?: string[];
  /** Antigravity agent 名：会追加到 args 为 `--agent <name>`（若尚未包含） */
  agent?: string;
  /** 兼容旧配置：已忽略 */
  apiKey?: string;
  baseURL?: string;
  maxTotalTokens?: number;
}

export const DEFAULT_ANTIGRAVITY_MODEL = "gemini-4-hydrogen";
/** 官方文档列出的 Antigravity 底层模型（也允许自定义） */
export const ANTIGRAVITY_MODELS = [
  "gemini-4-hydrogen",
  "gemini-4-carbon",
  "gemini-4-neon",
  "gemini-3.8-flash",
  "gemini-3.6-flash",
  "gemini-3.5-flash-lite",
];

export const DEFAULT_ANTIGRAVITY_ACP_COMMAND = "agy";
export const DEFAULT_ANTIGRAVITY_ACP_ARGS = ["acp"];

/**
 * Google Antigravity → 本机 `agy acp`（Agent Client Protocol）。
 * 凭据用 `agy` CLI 登录态，不走 @google/genai Interactions API，也不需要 API Key。
 * 在本机跑，能读写工作区（不再是云端空沙箱）。
 */
export function googleAntigravity(o: GoogleAntigravityOptions): AgentBackend {
  const command = (o.command ?? "").trim() || DEFAULT_ANTIGRAVITY_ACP_COMMAND;
  let args = o.args?.length ? [...o.args] : [...DEFAULT_ANTIGRAVITY_ACP_ARGS];
  const agent = (o.agent ?? "").trim();
  if (agent && !args.includes("--agent")) args = [...args, "--agent", agent];
  return acpAgent({
    id: o.id,
    command,
    args,
    model: (o.model ?? "").trim() || DEFAULT_ANTIGRAVITY_MODEL,
    label: "Google Antigravity",
  });
}
