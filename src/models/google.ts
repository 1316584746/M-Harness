import { randomUUID } from "node:crypto";
import type { ModelAdapter, ModelReply, Msg, ToolCall, ToolSpec, Usage } from "../core/types";
import { toJsonSchema } from "./http";
import { loadImages } from "./images";

export interface GoogleOptions {
  id: string;
  apiKey: string;
  model: string;
  /** 可选：自定义 Gemini API 根地址（代理 / 中转）；不填用官方 https://generativelanguage.googleapis.com */
  baseURL?: string;
  temperature?: number;
  /** 单次回复最大输出 token（不填用模型默认） */
  maxTokens?: number;
  /** 单测注入：替换真正的 GoogleGenAI 客户端（不传则动态 import @google/genai） */
  client?: GoogleClientLike;
}

export interface GoogleClientLike {
  models: {
    generateContentStream(params: unknown): Promise<AsyncIterable<any>>;
    generateContent(params: unknown): Promise<any>;
  };
}

async function loadClient(o: GoogleOptions): Promise<GoogleClientLike> {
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
    ...(o.baseURL ? { httpOptions: { baseUrl: o.baseURL.replace(/\/+$/, "") } } : {}),
  }) as GoogleClientLike;
}

/** 把 Gemini 的报错翻成人话（Key 错 / 没权限 / 额度 / 模型名不对） */
export function explainGoogleError(e: any): string {
  const raw = String(e?.message ?? e ?? "未知错误");
  const status = Number(e?.status ?? e?.code ?? 0);
  if (/API key not valid|API_KEY_INVALID/i.test(raw)) return `API Key 无效：${raw.slice(0, 220)}`;
  if (status === 400 && /api[ _-]?key/i.test(raw)) return `API Key 无效：${raw.slice(0, 220)}`;
  if (status === 401 || status === 403 || /PERMISSION_DENIED|UNAUTHENTICATED/i.test(raw)) return `API Key 无效或没有权限（${status || 403}）：${raw.slice(0, 220)}`;
  if (status === 429 || /RESOURCE_EXHAUSTED|quota exceeded/i.test(raw)) return `请求太频繁或额度用完（429）：${raw.slice(0, 220)}`;
  if (status === 404 || /NOT_FOUND/i.test(raw)) return `模型名或地址不对（404）：${raw.slice(0, 220)}。请检查模型名（例如 gemini-2.5-flash）`;
  return raw;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * Harness 消息 → Gemini generateContent 的 contents。
 * - system 消息由调用方拼进 config.systemInstruction（这里跳过）
 * - assistant 有 contentBlocks（上一轮 Gemini 原样返回的 parts，含 thoughtSignature / functionCall）就原样回传，保留思考签名
 * - 连续的 tool 结果合并进同一条 user 消息的多个 functionResponse part
 */
export function toGoogleContents(messages: Msg[]): Array<{ role: "user" | "model"; parts: any[] }> {
  const out: Array<{ role: "user" | "model"; parts: any[] }> = [];
  const callName = new Map<string, string>();
  for (const m of messages) for (const c of m.toolCalls ?? []) if (c.id) callName.set(c.id, c.name);

  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]!;
    if (m.role === "system") continue;
    if (m.role === "user") {
      const parts: any[] = [];
      for (const img of loadImages(m.images)) parts.push({ inlineData: { mimeType: img.mime, data: img.data } });
      if (m.content) parts.push({ text: m.content });
      if (parts.length) out.push({ role: "user", parts });
      continue;
    }
    if (m.role === "assistant") {
      let parts: any[];
      if (Array.isArray(m.contentBlocks) && m.contentBlocks.length) {
        parts = m.contentBlocks.filter(isObj);
      } else {
        parts = [];
        if (m.content) parts.push({ text: m.content });
        for (const c of m.toolCalls ?? []) parts.push({ functionCall: { name: c.name, args: isObj(c.args) ? c.args : {} } });
      }
      if (parts.length) out.push({ role: "model", parts });
      continue;
    }
    if (m.role === "tool") {
      const parts: any[] = [];
      while (i < messages.length && messages[i]!.role === "tool") {
        const t = messages[i]!;
        const id = t.toolCallId ?? "";
        const name = (id && callName.get(id)) || "tool";
        parts.push({
          functionResponse: {
            // g_ 前缀是本地生成的占位 id（Gemini 2.5 不带 id），不要传回去；服务端返回的 id 要原样带上
            ...(id && !id.startsWith("g_") ? { id } : {}),
            name,
            response: { output: t.content },
          },
        });
        i++;
      }
      i--; // for 循环的 i++ 补回来
      if (parts.length) out.push({ role: "user", parts });
      continue;
    }
  }
  return out;
}

function toGoogleTools(tools: ToolSpec[]): unknown[] | undefined {
  if (!tools.length) return undefined;
  return [
    {
      functionDeclarations: tools.map(t => ({
        name: t.name,
        description: t.description,
        // Gemini SDK 会走 processJsonSchema（type 转大写、去掉 additionalProperties）；zod 生成的 JSON Schema 直接给
        parameters: toJsonSchema(t),
      })),
    },
  ];
}

function usageOf(u: any): Usage | undefined {
  if (!u || typeof u !== "object") return undefined;
  const input = Number(u.promptTokenCount ?? 0) || 0;
  const candidates = Number(u.candidatesTokenCount ?? 0) || 0;
  const thoughts = Number(u.thoughtsTokenCount ?? 0) || 0;
  const output = candidates + thoughts;
  const total = Number(u.totalTokenCount ?? 0) || input + output;
  const cached = Number(u.cachedContentTokenCount ?? 0) || 0;
  if (!total && !input && !output) return undefined;
  return { input, output, total, ...(cached > 0 ? { cached } : {}) };
}

/**
 * Google Gemini 适配器（官方 @google/genai SDK）：走 generateContentStream 流式。
 * 支持文本 / 思考（thought 分片走 thinking 进度）/ 函数调用（toolCalls）；工具结果作为 functionResponse 回传。
 */
export function google(o: GoogleOptions): ModelAdapter {
  return {
    id: o.id,
    async chat(messages, tools, signal, onProgress): Promise<ModelReply> {
      const client = await loadClient(o);
      const system = messages
        .filter(m => m.role === "system")
        .map(m => m.content)
        .join("\n\n");
      const contents = toGoogleContents(messages);
      const toolDecls = toGoogleTools(tools);
      const config: Record<string, unknown> = {
        ...(system ? { systemInstruction: system } : {}),
        ...(toolDecls ? { tools: toolDecls } : {}),
        // 工具由 harness 自己执行，不让 SDK 的自动函数调用插手
        automaticFunctionCalling: { disable: true },
        abortSignal: signal,
        ...(o.temperature !== undefined ? { temperature: o.temperature } : {}),
        ...(o.maxTokens !== undefined ? { maxOutputTokens: o.maxTokens } : {}),
      };
      const params = { model: o.model, contents, config };

      let text = "";
      let reasoning = "";
      const calls: ToolCall[] = [];
      const rawParts: any[] = [];
      let usage: Usage | undefined;
      let sawChunk = false;
      let blockReason = "";

      const consumeChunk = (chunk: any) => {
        sawChunk = true;
        if (chunk?.promptFeedback?.blockReason) blockReason = String(chunk.promptFeedback.blockReason);
        const u = usageOf(chunk?.usageMetadata);
        if (u) usage = u;
        const parts = chunk?.candidates?.[0]?.content?.parts;
        if (!Array.isArray(parts)) return;
        for (const part of parts) {
          if (!isObj(part)) continue;
          if (part.functionCall && isObj(part.functionCall)) {
            const fc: any = part.functionCall;
            const name = typeof fc.name === "string" ? fc.name : "";
            if (!name) continue;
            const id = typeof fc.id === "string" && fc.id ? fc.id : `g_${randomUUID().slice(0, 12)}`;
            const args = isObj(fc.args) ? fc.args : {};
            calls.push({ id, name, args });
            rawParts.push(part);
            continue;
          }
          if (typeof part.text === "string") {
            rawParts.push(part);
            if (part.thought === true) {
              reasoning += part.text;
              if (part.text) onProgress?.(part.text, "thinking");
            } else if (part.text) {
              text += part.text;
              onProgress?.(part.text, "text");
            }
          }
        }
      };

      try {
        if (signal.aborted) throw new Error("已中断");
        const stream = await client.models.generateContentStream(params);
        for await (const chunk of stream) {
          if (signal.aborted) throw new Error("已中断");
          consumeChunk(chunk);
        }
        // 某些中转 / 网关不发流式（一帧都没有）：退回非流式再来一次
        if (!sawChunk) {
          const resp = await client.models.generateContent(params);
          if (signal.aborted) throw new Error("已中断");
          consumeChunk(resp);
        }
      } catch (e: any) {
        if (signal.aborted || /已中断/.test(String(e?.message ?? ""))) throw new Error("已中断");
        throw new Error(explainGoogleError(e));
      }

      if (blockReason && !text && !calls.length && !reasoning) {
        throw new Error(`Gemini 拒绝了这次请求（blockReason=${blockReason}）`);
      }
      const message: Msg = {
        role: "assistant",
        content: text,
        ...(reasoning ? { reasoning } : {}),
        ...(rawParts.length ? { contentBlocks: rawParts } : {}),
      };
      return {
        message,
        ...(calls.length ? { toolCalls: calls } : {}),
        ...(usage ? { usage } : {}),
      };
    },
  };
}
