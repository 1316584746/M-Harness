import type { ModelAdapter, ModelReply, Msg, ProgressKind, ToolCall, ToolSpec } from "../core/types";
import { trimReasoning } from "../core/context";
import { newOpenCodeSession, opencodeHeaders } from "./endpoint";
import { postJson, postJsonStream, safeParseArgs, streamNotSupported, toJsonSchema } from "./http";
import { loadImages } from "./images";
import { assistantFromOpenAIMessage, contentIsReasoningFallback, peelThinkTags } from "./reply-text";
import { OpenAIStreamAccumulator } from "./openai-stream";
import { applyThinkingRequest, detectOpenAICompat, type OpenAICompatProfile } from "./thinking-format";

export interface OpenAICompatOptions {
  id: string;
  /** 例如 https://api.openai.com/v1 、https://api.deepseek.com 、各类中转地址 */
  baseURL: string;
  apiKey: string;
  model: string;
  temperature?: number;
  /** 思考强度（Thinking）：发给 OpenAI 兼容接口的 reasoning_effort（low / medium / high / max）；不填 = 模型默认 */
  effort?: string;
  extraHeaders?: Record<string, string>;
  /** 额外请求体字段（如 reasoning_effort、thinking 等厂商私有参数） */
  extraBody?: Record<string, unknown>;
}

export { assistantFromOpenAIMessage, textOf } from "./reply-text";

/**
 * OpenAI Chat Completions 兼容适配器。
 * 一个适配器覆盖：OpenAI / Codex 系列模型 / DeepSeek / 通义 / Kimi / 智谱 / Ollama / vLLM / 各类中转。
 *
 * 默认走 SSE 流式，并把 delta.content / reasoning_* / tool_calls 分流（对齐 Flowship）；
 * 对方不支持 stream 时自动回退非流式。
 */
export function openaiCompat(o: OpenAICompatOptions): ModelAdapter {
  const url = o.baseURL.replace(/\/+$/, "") + "/chat/completions";
  const profile = detectOpenAICompat(o.baseURL, o.model);
  // OpenCode Go 必须带稳定的 x-opencode-session，否则 400 MissingSessionID；同一适配器复用同一个会话 ID
  const ocHeaders = opencodeHeaders(o.baseURL, newOpenCodeSession());
  return {
    id: o.id,
    async chat(messages, tools, signal, onProgress): Promise<ModelReply> {
      const headers = { authorization: `Bearer ${o.apiKey}`, ...ocHeaders, ...o.extraHeaders };
      // 提示缓存：OpenAI / DeepSeek 等是服务端自动前缀缓存（不用标记）；需要显式 cache_control 的是 OpenRouter。
      // 只对 OpenRouter 试带缓存，被拒（400）就去掉重试并记住该端点；其余共用层优化（去重/步数预算/上下文裁剪）对所有模型通道一致生效
      const cacheKey = `${o.baseURL}|${o.model}`;
      const useCache = profile.thinkingFormat === "openrouter" && !NO_CACHE.has(cacheKey);
      const attempt = async (cache: boolean): Promise<ModelReply> => {
        const body = buildBody(o, messages, tools, profile);
        if (cache) applyOpenRouterCache(body);
        try {
          return await chatStream(url, headers, body, signal, onProgress);
        } catch (e: any) {
          if (signal.aborted) throw e;
          // 网关把 stream 请求直接答成整包 JSON：当场用，不再打第二次
          if (e?.nonStreamJson) return replyFromCompletion(e.nonStreamJson);
          if (!streamNotSupported(e)) throw e;
          const { stream: _s, ...once } = body;
          return chatOnce(url, headers, once, signal);
        }
      };
      try {
        return await attempt(useCache);
      } catch (e: any) {
        if (!useCache || signal.aborted || !is400(e)) throw e;
        try {
          const r = await attempt(false);
          NO_CACHE.add(cacheKey);
          return r;
        } catch {
          throw e;
        }
      }
    },
  };
}

/** 试过提示缓存被拒（400）的端点+模型：以后不再带 cache_control（进程内记忆，重启后重新试） */
const NO_CACHE = new Set<string>();

function is400(e: any): boolean {
  return e?.status === 400 || /\b400\b/.test(String(e?.message ?? ""));
}

/** OpenRouter 的提示缓存：在 system 与最后一条消息的文本上打 cache_control（命中部分按缓存价计费） */
function applyOpenRouterCache(body: Record<string, unknown>): void {
  const cc = { type: "ephemeral" };
  const msgs = body.messages as Array<Record<string, unknown>>;
  const mark = (m: Record<string, unknown>) => {
    if (typeof m.content === "string" && m.content) m.content = [{ type: "text", text: m.content, cache_control: cc }];
  };
  const sys = msgs.find(m => m.role === "system");
  if (sys) mark(sys);
  const last = msgs.at(-1);
  if (last && last.role !== "system") mark(last);
}

function buildBody(
  o: OpenAICompatOptions,
  messages: Msg[],
  tools: ToolSpec[],
  profile: OpenAICompatProfile,
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: o.model,
    messages: messages.map(m => toWire(m, profile)),
    stream: true,
    ...(o.temperature !== undefined ? { temperature: o.temperature } : {}),
    ...(o.effort ? { reasoning_effort: o.effort } : {}),
    ...o.extraBody,
  };
  // extraBody 可能盖掉 stream；强制流式（回退路径会再删）
  body.stream = true;
  if (tools.length) body.tools = tools.map(toWireTool);
  applyThinkingRequest(body, profile, o.model);
  return body;
}

async function chatStream(
  url: string,
  headers: Record<string, string>,
  body: Record<string, unknown>,
  signal: AbortSignal,
  onProgress?: (line: string, kind?: ProgressKind) => void,
): Promise<ModelReply> {
  const acc = new OpenAIStreamAccumulator();
  let sawChunk = false;
  for await (const chunk of postJsonStream(url, headers, body, signal)) {
    if (chunk?.error) {
      const m = chunk.error?.message ?? chunk.error?.msg ?? JSON.stringify(chunk.error).slice(0, 200);
      throw Object.assign(new Error(typeof m === "string" ? m : "流式响应 error"), { fatal: true });
    }
    sawChunk = true;
    acc.push(chunk, onProgress);
  }
  const toolCalls = acc.toolCalls();
  // 一个 SSE 帧都没有：多半不是真流式（网关直接丢了 JSON 正文），回退非流式
  if (!sawChunk) {
    throw Object.assign(new Error("stream returned empty"), {
      fatal: true,
      bodyText: "stream not supported or empty",
    });
  }
  // 有帧但正文/思考/工具都空：合法空回复（拒答等），不要再打一次非流式（会双倍计费）
  const peeled = peelThinkTags(acc.content);
  const reasoning = [acc.reasoning, peeled.thinking].filter(Boolean).join("\n");
  return {
    message: {
      role: "assistant",
      content: peeled.visible,
      ...(reasoning ? { reasoning } : {}),
    },
    toolCalls,
    usage: acc.usage,
  };
}

async function chatOnce(
  url: string,
  headers: Record<string, string>,
  body: Record<string, unknown>,
  signal: AbortSignal,
): Promise<ModelReply> {
  // retries: 0——失败重试由上层 loop 统一做，适配器内不再叠一层（避免整份上下文被重复发送）
  return replyFromCompletion(await postJson(url, headers, body, signal, 0));
}

function replyFromCompletion(json: any): ModelReply {
  const msg = json?.choices?.[0]?.message;
  if (!msg) throw new Error(`响应缺少 choices：${JSON.stringify(json).slice(0, 300)}`);

  const toolCalls: ToolCall[] | undefined = msg.tool_calls?.length
    ? msg.tool_calls.map((c: any) => ({
        id: c.id,
        name: c.function?.name,
        args: safeParseArgs(c.function?.arguments),
      }))
    : undefined;
  const u = json.usage;
  const cached = u ? Number(u.prompt_tokens_details?.cached_tokens ?? u.prompt_cache_hit_tokens ?? u.cached_tokens ?? 0) : 0;
  return {
    message: assistantFromOpenAIMessage(msg),
    toolCalls,
    usage: u
      ? { input: u.prompt_tokens ?? 0, output: u.completion_tokens ?? 0, total: u.total_tokens ?? 0, ...(cached > 0 ? { cached } : {}) }
      : undefined,
  };
}

function toWireTool(t: ToolSpec) {
  return { type: "function", function: { name: t.name, description: t.description, parameters: toJsonSchema(t) } };
}

function toWire(m: Msg, profile: OpenAICompatProfile): Record<string, unknown> {
  if (m.role === "tool") return { role: "tool", tool_call_id: m.toolCallId, content: m.content };
  if (m.role === "assistant") {
    // 正文若是从思考链顶上来的，回传时 content 留空，reasoning_content 原样带上（各家保留式思考通用）
    const out: Record<string, unknown> = {
      role: "assistant",
      content: contentIsReasoningFallback(m) ? null : m.content || null,
    };
    // 历史里的思考链只回传截断后的尾部：整段 CoT 每步都塞回去，会显著拖慢后续思考
    const reasoning = trimReasoning(m.reasoning);
    if (reasoning) out.reasoning_content = reasoning;
    else if (profile.requiresReasoningContentOnAssistantMessages) out.reasoning_content = "";
    if (m.toolCalls?.length) {
      out.tool_calls = m.toolCalls.map(c => ({
        id: c.id,
        type: "function",
        function: { name: c.name, arguments: JSON.stringify(c.args ?? {}) },
      }));
    }
    return out;
  }
  if (m.role === "user" && m.images?.length) {
    const imgs = loadImages(m.images);
    if (imgs.length) {
      return {
        role: "user",
        content: [
          ...(m.content ? [{ type: "text", text: m.content }] : []),
          ...imgs.map(i => ({ type: "image_url", image_url: { url: `data:${i.mime};base64,${i.data}` } })),
        ],
      };
    }
  }
  return { role: m.role, content: m.content };
}
