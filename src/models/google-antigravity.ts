import type { AgentBackend, Usage } from "../core/types";
import { explainGoogleError } from "./google";

export interface GoogleAntigravityOptions {
  id: string;
  apiKey: string;
  /** 底层 Gemini 模型：gemini-4-hydrogen（默认）/ gemini-4-carbon / gemini-4-neon / gemini-3.8-flash / gemini-3.6-flash / gemini-3.5-flash-lite */
  model?: string;
  /** 可选：自定义 Gemini API 根地址（代理 / 中转），不填用官方 https://generativelanguage.googleapis.com */
  baseURL?: string;
  /** 可选：单次任务 token 上限（agent_config.max_total_tokens）；不填不限制 */
  maxTotalTokens?: number;
  /** 可选：Antigravity agent 名；不填用 antigravity-preview-09-2026 */
  agent?: string;
  /** 单测注入：替换真正的 GoogleGenAI 客户端（不传则动态 import @google/genai） */
  client?: GoogleAntigravityClientLike;
}

export interface GoogleAntigravityClientLike {
  interactions: {
    create(params: Record<string, unknown>, options?: { signal?: AbortSignal }): Promise<any>;
    get?(id: string, params?: Record<string, unknown> | null, options?: { signal?: AbortSignal }): Promise<any>;
  };
}

export const DEFAULT_ANTIGRAVITY_AGENT = "antigravity-preview-09-2026";
export const DEFAULT_ANTIGRAVITY_MODEL = "gemini-4-hydrogen";
/** 官方文档列出的 Antigravity agent_config.model 可选值（也允许自定义） */
export const ANTIGRAVITY_MODELS = ["gemini-4-hydrogen", "gemini-4-carbon", "gemini-4-neon", "gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.5-flash-lite"];

async function loadClient(o: GoogleAntigravityOptions): Promise<GoogleAntigravityClientLike> {
  if (o.client) return o.client;
  let mod: any;
  try {
    mod = await import(/* @vite-ignore */ "@google/genai");
  } catch (e: any) {
    throw new Error(`无法加载 @google/genai（请先安装可选依赖 @google/genai）：${e?.message ?? e}`);
  }
  const GoogleGenAI = mod.GoogleGenAI ?? mod.default?.GoogleGenAI;
  if (!GoogleGenAI) throw new Error("@google/genai 里没有 GoogleGenAI 导出");
  return new GoogleGenAI({
    apiKey: o.apiKey,
    // Interactions API（Antigravity agent）走 v1beta；官方示例也是这样配
    httpOptions: { apiVersion: "v1beta", ...(o.baseURL ? { baseUrl: o.baseURL.replace(/\/+$/, "") } : {}) },
  }) as GoogleAntigravityClientLike;
}

/** Google 侧的报错翻成人话：优先点出 Antigravity 没开通 / 没有预览权限，其余复用 Gemini 的翻译 */
export function explainAntigravityError(e: any): string {
  const raw = String(e?.message ?? e ?? "未知错误");
  const status = Number(e?.status ?? e?.code ?? 0);
  if (/antigravity/i.test(raw) && /not (available|enabled|supported)|permission|access|preview|allowlist/i.test(raw)) {
    return `当前 API Key / 项目没有开通 Antigravity agent（预览）权限：${raw.slice(0, 220)}`;
  }
  if (status === 402 || /billing|payment|balance/i.test(raw)) return `Gemini API 账户未开通结算或额度已用完（402）：${raw.slice(0, 220)}`;
  return explainGoogleError(e);
}

/** Interactions 的 Usage → Harness 的 Usage（思考 token 算进 output） */
export function antigravityUsage(u: any): Usage | undefined {
  if (!u || typeof u !== "object") return undefined;
  const input = Number(u.total_input_tokens ?? 0) || 0;
  const output = (Number(u.total_output_tokens ?? 0) || 0) + (Number(u.total_thought_tokens ?? 0) || 0);
  const total = Number(u.total_tokens ?? 0) || input + output;
  const cached = Number(u.total_cached_tokens ?? 0) || 0;
  if (!total && !input && !output) return undefined;
  return { input, output, total, ...(cached > 0 ? { cached } : {}) };
}

function contentText(c: any): string {
  if (!c) return "";
  if (typeof c === "string") return c;
  if (Array.isArray(c)) return c.map(contentText).join("");
  if (typeof c.text === "string") return c.text;
  if (Array.isArray(c.parts)) return c.parts.map(contentText).join("");
  if (Array.isArray(c.content)) return c.content.map(contentText).join("");
  return "";
}

/** 从 Interaction.steps 里取最后一段模型输出文字（流式事件里没带 output_text 时的兜底） */
export function textFromAntigravitySteps(steps: any[]): string {
  let out = "";
  for (const s of steps ?? []) {
    if (!s || s.type !== "model_output") continue;
    const t = Array.isArray(s.content) ? s.content.map(contentText).join("") : contentText(s.content);
    if (t) out = t;
  }
  return out;
}

/**
 * Google Antigravity 托管 Agent（官方 @google/genai 的 Interactions API）：
 * 一次调用由 Google 云端 Linux 沙箱里的 Antigravity agent 自己规划 / 执行代码 / 查网页，返回最终文本。
 * 注意：它在云端沙箱里跑，看不到本机工作区；要直接改本机仓库请用 Google Gemini 模型（google）或 Antigravity CLI（agy）。
 * 同一个 sessionKey（对话 / 任务）会带 previous_interaction_id + environment_id 续接上次的上下文与沙箱。
 */
/** 会话续接记录保留 7 天（云端沙箱 / interaction 也可能已过期） */
const SESSION_TTL_MS = 7 * 24 * 3600 * 1000;

export function googleAntigravity(o: GoogleAntigravityOptions): AgentBackend {
  const sessions = new Map<string, { interactionId: string; environmentId: string; at: number }>();

  return {
    id: o.id,
    async run({ prompt, sessionKey, resumePrompt, freshSession, signal, onProgress }) {
      const client = await loadClient(o);
      const hit = sessionKey && !freshSession ? sessions.get(sessionKey) : undefined;
      const prev = hit && Date.now() - hit.at < SESSION_TTL_MS ? hit : undefined;
      if (sessionKey && !freshSession && hit && !prev) sessions.delete(sessionKey);
      const input = prev && resumePrompt ? resumePrompt : prompt;
      const model = (o.model ?? "").trim() || DEFAULT_ANTIGRAVITY_MODEL;
      const agent = (o.agent ?? "").trim() || DEFAULT_ANTIGRAVITY_AGENT;
      const agentConfig: Record<string, unknown> = { type: "antigravity", model };
      if (o.maxTotalTokens && o.maxTotalTokens > 0) agentConfig.max_total_tokens = String(Math.round(o.maxTotalTokens));
      const params: Record<string, unknown> = {
        agent,
        input,
        // 续接时沿用上次的云端环境（沙箱里的文件还在）；新会话用 remote 开一个新沙箱
        environment: prev?.environmentId || "remote",
        agent_config: agentConfig,
        stream: true,
        ...(prev ? { previous_interaction_id: prev.interactionId } : {}),
      };

      let text = "";
      let usage: Usage | undefined;
      let interactionId = "";
      let environmentId = "";
      let failure = "";
      onProgress?.(`Antigravity 正在云端沙箱执行（${model}）…`, "status");

      try {
        if (signal.aborted) throw new Error("已中断");
        const created: any = await client.interactions.create(params, { signal });

        if (created && typeof created[Symbol.asyncIterator] === "function") {
          for await (const ev of created) {
            if (signal.aborted) throw new Error("已中断");
            const t = ev?.event_type;
            if (t === "step.delta") {
              const d = ev.delta ?? {};
              if (d.type === "text" && typeof d.text === "string" && d.text) {
                text += d.text;
                onProgress?.(d.text, "text");
              } else if (d.type === "thought_summary") {
                const tt = contentText(d.content);
                if (tt) onProgress?.(tt, "thinking");
              }
            } else if (t === "step.start") {
              const st = ev.step ?? {};
              if (st.type === "code_execution_call") onProgress?.("执行代码…", "tool");
              else if (st.type === "function_call" && st.name) onProgress?.(`调用工具 ${st.name}`, "tool");
              else if (st.type === "google_search_call") onProgress?.("搜索网页…", "tool");
              else if (st.type === "url_context_call") onProgress?.("读取网页…", "tool");
            } else if (t === "interaction.created") {
              if (ev.interaction?.id) interactionId = String(ev.interaction.id);
            } else if (t === "interaction.status_update") {
              if (ev.usage) usage = antigravityUsage(ev.usage) ?? usage;
            } else if (t === "interaction.completed") {
              const inter = ev.interaction ?? {};
              if (inter.id) interactionId = String(inter.id);
              if (inter.usage) usage = antigravityUsage(inter.usage) ?? usage;
              const stepText = textFromAntigravitySteps(inter.steps ?? []);
              if (!text && stepText) text = stepText;
              if (inter.status && inter.status !== "completed" && inter.status !== "incomplete") {
                const errs = (inter.errors ?? []).map((x: any) => x?.message).filter(Boolean).join("；");
                failure = errs || `状态 ${inter.status}`;
              }
            } else if (t === "error") {
              failure = String(ev.error?.message ?? ev.error?.code ?? "Antigravity 返回错误");
            }
          }
        } else {
          // 非流式响应（代理 / 测试替身）
          const r = created ?? {};
          if (r.id) interactionId = String(r.id);
          if (r.environment_id) environmentId = String(r.environment_id);
          text = typeof r.output_text === "string" ? r.output_text : textFromAntigravitySteps(r.steps ?? []);
          usage = antigravityUsage(r.usage) ?? usage;
          if (r.status && r.status !== "completed" && r.status !== "incomplete") {
            const errs = (r.errors ?? []).map((x: any) => x?.message).filter(Boolean).join("；");
            failure = errs || `状态 ${r.status}`;
          }
        }

        // 流式事件里通常没有 environment_id / output_text：补取一次完整 Interaction（取不到不影响这一轮结果）
        if (interactionId && !environmentId && client.interactions.get) {
          try {
            const full: any = await client.interactions.get(interactionId, null, { signal });
            if (full) {
              if (full.environment_id) environmentId = String(full.environment_id);
              if (!text && typeof full.output_text === "string") text = full.output_text;
              if (full.usage) usage = antigravityUsage(full.usage) ?? usage;
              if (full.status && full.status !== "completed" && full.status !== "incomplete" && !failure) {
                const errs = (full.errors ?? []).map((x: any) => x?.message).filter(Boolean).join("；");
                failure = errs || `状态 ${full.status}`;
              }
            }
          } catch {
            /* 补取失败只是没法续接，不影响这次结果 */
          }
        }
      } catch (e: any) {
        if (signal.aborted || /已中断/.test(String(e?.message ?? ""))) throw new Error("已中断");
        throw new Error(explainAntigravityError(e));
      }

      if (signal.aborted) throw new Error("已中断");
      if (sessionKey && interactionId && environmentId) sessions.set(sessionKey, { interactionId, environmentId, at: Date.now() });
      const out = text.trim();
      if (failure && !out) throw new Error(`Antigravity 运行失败：${failure}`);
      if (failure && out) onProgress?.(`注意：Antigravity 状态异常（${failure}）`, "status");
      return { text: out, ...(usage ? { usage } : {}) };
    },
  };
}
