import { z } from "zod";
import { bodyError, explainModelError } from "./endpoint";
import type { ToolSpec } from "../core/types";

/** POST JSON，对 429 / 5xx / 网络错误做指数退避重试 */
export async function postJson(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  signal: AbortSignal,
  retries = 2,
): Promise<any> {
  let lastErr: unknown;
  for (let i = 0; i <= retries; i++) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
        signal,
      });
      const text = await res.text();
      if (res.ok) {
        let json: any;
        try {
          json = JSON.parse(text);
        } catch {
          throw Object.assign(new Error(`服务商返回的不是 JSON（多半是地址不对，打到了网页上）：${text.slice(0, 120)}`), { fatal: true });
        }
        const be = bodyError(json, url);
        if (be) throw Object.assign(new Error(be), { fatal: true });
        return json;
      }
      const err = new Error(explainModelError(res.status, brief(text), url));
      if (res.status !== 429 && res.status < 500) throw Object.assign(err, { fatal: true });
      lastErr = err;
    } catch (e: any) {
      if (signal.aborted || e?.fatal) throw e;
      lastErr = e;
    }
    if (i < retries) await new Promise(r => setTimeout(r, 800 * 2 ** i));
  }
  throw lastErr;
}

/**
 * OpenAI 兼容 Chat Completions SSE：`data: {...}` / `data: [DONE]`。
 * 调用方负责在 body 里设 `stream: true`。
 */
export async function* postJsonStream(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  signal: AbortSignal,
): AsyncGenerator<any> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "text/event-stream", ...headers },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) {
    const text = await res.text();
    const err = new Error(explainModelError(res.status, brief(text), url));
    throw Object.assign(err, {
      fatal: res.status !== 429 && res.status < 500,
      status: res.status,
      bodyText: text,
    });
  }
  if (!res.body) throw Object.assign(new Error("流式响应没有 body"), { fatal: true });

  // 有的网关无视 stream:true，仍回 application/json 整包；或 HTTP 200 + 业务错误 JSON。
  // 这里直接解析，避免按 SSE 读空后再打第二次请求。
  const ct = (res.headers.get("content-type") || "").toLowerCase();
  if (ct.includes("application/json") && !ct.includes("text/event-stream") && !ct.includes("event-stream")) {
    const text = await res.text();
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      throw Object.assign(new Error(`服务商返回的不是 JSON：${text.slice(0, 120)}`), { fatal: true });
    }
    const be = bodyError(json, url);
    if (be) throw Object.assign(new Error(be), { fatal: true });
    throw Object.assign(new Error("stream returned json body"), {
      fatal: true,
      nonStreamJson: json,
      bodyText: text,
    });
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let finished = false;
  const take = function* (chunk: string): Generator<any> {
    buf += chunk;
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      let line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      if (line.endsWith("\r")) line = line.slice(0, -1);
      const ev = parseSseDataLine(line);
      if (ev === "done") {
        finished = true;
        return;
      }
      if (ev !== undefined) yield ev;
    }
  };
  try {
    while (!finished) {
      const { done, value } = await reader.read();
      if (done) break;
      yield* take(decoder.decode(value, { stream: true }));
    }
    // 连接结束时末行可能没有换行，把残留也吃掉
    if (!finished) yield* take(decoder.decode() + (buf.endsWith("\n") ? "" : "\n"));
  } finally {
    try {
      await reader.cancel();
    } catch {
      /* 已结束 */
    }
  }
}

function parseSseDataLine(line: string): any | "done" | undefined {
  const t = line.trim();
  if (!t || t.startsWith(":")) return undefined;
  if (!t.startsWith("data:")) return undefined;
  const data = t.slice(5).trim();
  if (data === "[DONE]") return "done";
  try {
    return JSON.parse(data);
  } catch {
    return undefined;
  }
}

/** 服务商明确不支持 stream 时，可回退到非流式 */
export function streamNotSupported(e: unknown): boolean {
  const msg = String((e as any)?.message ?? e).toLowerCase();
  const body = String((e as any)?.bodyText ?? "").toLowerCase();
  const s = msg + " " + body;
  return /stream(ing)?[\s\w.-]*(is\s+)?(not|un)-?\s*supported|does not support[\s\w.-]*stream|stream[\s\w.-]*disabled|stream returned empty|stream returned json body|不支持.*流/.test(s);
}

/** 从错误正文里取一句话：JSON 里的 message / msg，否则截断原文 */
function brief(text: string): string {
  try {
    const j = JSON.parse(text);
    const m = j?.error?.message ?? j?.error ?? j?.message ?? j?.msg;
    if (m) return typeof m === "string" ? m : JSON.stringify(m);
  } catch {
    /* 不是 JSON */
  }
  return text.replace(/\s+/g, " ").slice(0, 200);
}

/** zod → JSON Schema（去掉模型 API 不需要的 $schema） */
export function toJsonSchema(spec: ToolSpec): Record<string, unknown> {
  if (spec.jsonSchema) return spec.jsonSchema;
  const js: any = z.toJSONSchema(spec.schema);
  delete js.$schema;
  return js;
}

export function safeParseArgs(raw: unknown): unknown {
  if (typeof raw !== "string") return raw ?? {};
  try {
    return raw.trim() ? JSON.parse(raw) : {};
  } catch {
    return { __invalidJson: raw };
  }
}
