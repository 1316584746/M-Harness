import { anthropic } from "./anthropic";
import { checkAgyLogin, checkCliCommand } from "./cli-check";
import { normalizeEndpoint } from "./endpoint";
import { DEFAULT_GEMINI_ACP_COMMAND } from "./google";
import { DEFAULT_ANTIGRAVITY_ACP_COMMAND } from "./google-antigravity";
import { openaiCompat } from "./openai-compat";

export interface PingRequest {
  type?: string;
  baseURL?: string;
  apiKey?: string;
  model?: string;
  /** Google ACP：可执行文件 */
  command?: string;
  /** 思考强度（openai-compat 的 reasoning_effort） */
  effort?: string;
}

export interface PingResult {
  ok: boolean;
  error?: string;
  /** 实际使用的协议和地址（和填的不一样时，调用方可以据此纠正配置） */
  type?: "openai-compat" | "anthropic" | "google" | "google-antigravity";
  baseURL?: string;
  notes?: string[];
  ms?: number;
}

/**
 * 真发一次很小的对话请求：列模型接口通不代表对话接口能用（地址、协议、模型名、套餐权限都可能不对），
 * 添加 / 保存模型前用它验证，问题当场暴露，不留到用户第一次提问才报错。
 *
 * Google ACP 类型不发网络请求：只检测本机 CLI 能否启动（登录态由 CLI 自己管）。
 */
export async function pingModel(req: PingRequest, timeoutMs = 25_000): Promise<PingResult> {
  // Google ACP：检测 CLI 是否在 PATH / 指定路径可执行
  if (req.type === "google" || req.type === "google-antigravity") {
    const command =
      (req.command ?? "").trim() ||
      (req.type === "google-antigravity" ? DEFAULT_ANTIGRAVITY_ACP_COMMAND : DEFAULT_GEMINI_ACP_COMMAND);
    const t0 = Date.now();
    const r = await checkCliCommand(command, Math.min(timeoutMs, 12_000));
    if (!r.ok) return { ok: false, error: r.error ?? `找不到 ${command}`, type: req.type };
    const loginNote =
      req.type === "google-antigravity"
        ? (await checkAgyLogin(command))
          ? "已登录（agy login --status 确认）；未实际跑 ACP 会话"
          : "未实际跑 ACP 会话、未验证登录状态；未登录时实际对话会失败，请先在终端运行 agy login 用 Google 账号登录一次"
        : (req.apiKey ?? "").trim()
          ? "已配置 API Key（走 Key 登录，免终端登录）；未实际跑 ACP 会话"
          : "未实际跑 ACP 会话、未验证登录状态；未登录时实际对话会失败，请先在终端运行 gemini 并选 Login with Google 登录一次，或在设置里填 API Key 走 Key 登录";
    return {
      ok: true,
      type: req.type,
      notes: [
        `已检测到 ${command}${r.detail ? `（${r.detail}）` : ""}`,
        loginNote,
      ],
      ms: Date.now() - t0,
    };
  }

  const key = (req.apiKey ?? "").trim();
  const model = (req.model ?? "").trim();
  if (!key) return { ok: false, error: "请先填写 API Key" };
  if (!model) return { ok: false, error: "请先填写默认模型" };

  const n = normalizeEndpoint(req.type, req.baseURL);
  if (n.type === "openai-compat" && !n.baseURL) return { ok: false, error: "请先填写 Base URL" };
  if (n.baseURL && !/^https?:\/\//i.test(n.baseURL)) return { ok: false, error: "Base URL 必须以 http:// 或 https:// 开头" };

  const adapter =
    n.type === "anthropic"
      ? anthropic({ id: "ping", apiKey: key, model, baseURL: n.baseURL || undefined, maxTokens: 16 })
      : openaiCompat({ id: "ping", apiKey: key, model, baseURL: n.baseURL, ...(req.effort ? { effort: req.effort } : {}), extraBody: { max_tokens: 16 } });
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  const t0 = Date.now();
  try {
    await adapter.chat([{ role: "user", content: "hi" }], [], ac.signal);
    return { ok: true, type: n.type, baseURL: n.baseURL, notes: n.notes, ms: Date.now() - t0 };
  } catch (e: any) {
    const error = ac.signal.aborted ? `测试调用超过 ${Math.round(timeoutMs / 1000)} 秒没有响应` : String(e?.message ?? e);
    return { ok: false, error, type: n.type, baseURL: n.baseURL, notes: n.notes };
  } finally {
    clearTimeout(timer);
  }
}
