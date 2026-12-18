import type { AgentBackend } from "../core/types";
import { acpAgent } from "./acp-agent";

export interface GoogleOptions {
  id: string;
  model: string;
  /** 可执行文件，默认 gemini */
  command?: string;
  /** ACP 参数，默认 ["--acp"] */
  args?: string[];
  /** 透传给子进程的环境变量（如 GEMINI_API_KEY 走 API Key 登录，免浏览器 OAuth） */
  env?: Record<string, string>;
  /** 兼容旧配置：已忽略（改走本机 CLI 登录） */
  apiKey?: string;
  baseURL?: string;
  temperature?: number;
  maxTokens?: number;
}

/** 没有远程列模型接口时的兜底目录（CLI 登录后实际可用集以账号为准） */
export const GEMINI_ACP_MODELS = [
  "gemini-2.5-pro",
  "gemini-2.5-flash",
  "gemini-3.1-pro-preview",
  "gemini-3.1-flash-lite",
  "gemini-3.8-flash",
  "gemini-3.6-flash",
  "gemini-3.5-flash-lite",
];

export const DEFAULT_GEMINI_ACP_COMMAND = "gemini";
export const DEFAULT_GEMINI_ACP_ARGS = ["--acp"];

/**
 * Google Gemini → 本机 Gemini CLI 的 ACP 模式（`gemini --acp`）。
 * 凭据用 CLI 登录态，不走 @google/genai SDK，也不需要 API Key。
 * 工具由 Gemini CLI 自带（能读写本机工作区）；Harness 插件 / MCP 第一版不桥接。
 */
export function google(o: GoogleOptions): AgentBackend {
  const command = (o.command ?? "").trim() || DEFAULT_GEMINI_ACP_COMMAND;
  const args = o.args?.length ? o.args : DEFAULT_GEMINI_ACP_ARGS;
  return acpAgent({
    id: o.id,
    command,
    args,
    model: o.model,
    env: o.env,
    label: "Google Gemini",
  });
}
