import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { google, toGoogleContents } from "../src/models/google";
import { probeKey } from "../src/models/probe";
import { parseConfig, ProviderRegistry } from "../src/config";
import type { ToolSpec } from "../src/core/types";

const fakeTool = (name = "read_file"): ToolSpec => ({
  name,
  description: "读文件",
  schema: z.object({ path: z.string().describe("路径") }),
});

describe("Google Gemini 提供方（@google/genai SDK）", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("配置里能写 google 提供方：注册表能取到模型类 provider、描述 / 模型名正确、缺 Key 报错", () => {
    const cfg = parseConfig({ providers: { gem: { type: "google", apiKey: "k", model: "gemini-2.5-flash" } } });
    const reg = new ProviderRegistry(cfg);
    expect(reg.describe("gem")).toContain("Google Gemini · gemini-2.5-flash");
    expect(reg.modelOf("gem")).toBe("gemini-2.5-flash");
    expect(reg.get("gem", "gemini-2.5-pro")).toMatchObject({ kind: "model", id: "gem" });
    const noKey = new ProviderRegistry(parseConfig({ providers: { g2: { type: "google", model: "gemini-2.5-flash" } } }));
    expect(() => noKey.get("g2")).toThrow(/缺少 apiKey/);
  });

  it("消息转换：system 不放进 contents；assistant 工具调用 / 连续工具结果合并；占位 g_ id 不回传", () => {
    const contents = toGoogleContents([
      { role: "system", content: "sys" },
      { role: "user", content: "读文件" },
      { role: "assistant", content: "我读一下", toolCalls: [{ id: "g_abc", name: "read_file", args: { path: "a.txt" } }] },
      { role: "tool", toolCallId: "g_abc", content: "内容A" },
      { role: "tool", toolCallId: "g_abc", content: "内容B" },
      { role: "user", content: "继续" },
    ]);
    expect(contents.map(c => c.role)).toEqual(["user", "model", "user", "user"]);
    expect(contents[0]!.parts).toEqual([{ text: "读文件" }]);
    expect(contents[1]!.parts).toEqual([
      { text: "我读一下" },
      { functionCall: { name: "read_file", args: { path: "a.txt" } } },
    ]);
    // 连续两条 tool → 同一条 user 的多个 functionResponse；g_ 占位 id 不带回
    expect(contents[2]!.parts).toHaveLength(2);
    expect(contents[2]!.parts[0]).toMatchObject({ functionResponse: { name: "read_file", response: { output: "内容A" } } });
    expect((contents[2]!.parts[0] as any).functionResponse.id).toBeUndefined();
  });

  it("chat：流式文本 / 思考 / 函数调用 / usage，以及请求里的 systemInstruction + tools + 禁用 AFC", async () => {
    let seen: any;
    const client = {
      models: {
        generateContentStream: async (params: any) => {
          seen = params;
          async function* gen() {
            yield { candidates: [{ content: { parts: [{ text: "想一想", thought: true }] } }] };
            yield {
              candidates: [
                {
                  content: {
                    parts: [
                      { text: "好的" },
                      { functionCall: { name: "read_file", args: { path: "a.txt" } }, thoughtSignature: "sig-1" },
                    ],
                  },
                },
              ],
              usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, thoughtsTokenCount: 2, totalTokenCount: 17, cachedContentTokenCount: 4 },
            };
          }
          return gen();
        },
        generateContent: async () => {
          throw new Error("不该走非流式");
        },
      },
    };
    const progress: Array<[string, string]> = [];
    const r = await google({ id: "g", apiKey: "k", model: "gemini-2.5-flash", temperature: 0.3, client }).chat(
      [
        { role: "system", content: "你是助手" },
        { role: "user", content: "读 a.txt" },
      ],
      [fakeTool()],
      new AbortController().signal,
      (line, kind) => progress.push([line, kind ?? ""]),
    );
    expect(seen.model).toBe("gemini-2.5-flash");
    expect(seen.config.systemInstruction).toBe("你是助手");
    expect(seen.config.temperature).toBe(0.3);
    expect(seen.config.automaticFunctionCalling).toEqual({ disable: true });
    expect(seen.contents).toEqual([{ role: "user", parts: [{ text: "读 a.txt" }] }]);
    expect(seen.config.tools[0].functionDeclarations[0]).toMatchObject({ name: "read_file", description: "读文件" });
    expect(seen.config.tools[0].functionDeclarations[0].parameters).toMatchObject({ type: "object" });
    expect(r.message.content).toBe("好的");
    expect(r.message.reasoning).toBe("想一想");
    expect(r.message.contentBlocks?.length).toBe(3);
    expect(r.toolCalls).toHaveLength(1);
    expect(r.toolCalls![0]).toMatchObject({ name: "read_file", args: { path: "a.txt" } });
    expect(r.toolCalls![0]!.id.startsWith("g_")).toBe(true);
    expect(r.usage).toEqual({ input: 10, output: 7, total: 17, cached: 4 });
    expect(progress).toEqual([
      ["想一想", "thinking"],
      ["好的", "text"],
    ]);
  });

  it("工具结果回传：有 contentBlocks（含签名）原样回传，服务端真实 functionCall id 带进 functionResponse", async () => {
    let seen: any;
    const client = {
      models: {
        generateContentStream: async (params: any) => {
          seen = params;
          async function* gen() {
            yield { candidates: [{ content: { parts: [{ text: "收到" }] } }] };
          }
          return gen();
        },
        generateContent: async () => ({}),
      },
    };
    const blocks = [{ functionCall: { id: "fc_real", name: "read_file", args: { path: "a.txt" } }, thoughtSignature: "sig-x" }];
    const r = await google({ id: "g", apiKey: "k", model: "gemini-2.5-flash", client }).chat(
      [
        { role: "user", content: "读 a.txt" },
        { role: "assistant", content: "", toolCalls: [{ id: "fc_real", name: "read_file", args: { path: "a.txt" } }], contentBlocks: blocks },
        { role: "tool", toolCallId: "fc_real", content: "ok" },
      ],
      [fakeTool()],
      new AbortController().signal,
    );
    expect(seen.contents[1]).toEqual({ role: "model", parts: blocks });
    expect(seen.contents[2].role).toBe("user");
    expect(seen.contents[2].parts[0]).toEqual({ functionResponse: { id: "fc_real", name: "read_file", response: { output: "ok" } } });
    expect(r.message.content).toBe("收到");
  });

  it("流式一帧都没有时退回 generateContent（非流式）；报错翻成可读原因", async () => {
    let fallback = 0;
    const client = {
      models: {
        generateContentStream: async () => {
          async function* gen() {}
          return gen();
        },
        generateContent: async () => {
          fallback++;
          return { candidates: [{ content: { parts: [{ text: "非流式结果" }] } }], usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 2, totalTokenCount: 5 } };
        },
      },
    };
    const r = await google({ id: "g", apiKey: "k", model: "m", client }).chat([{ role: "user", content: "hi" }], [], new AbortController().signal);
    expect(fallback).toBe(1);
    expect(r.message.content).toBe("非流式结果");
    expect(r.usage).toEqual({ input: 3, output: 2, total: 5 });

    const bad = {
      models: {
        generateContentStream: async () => {
          throw Object.assign(new Error("API key not valid. Please pass a valid API key."), { status: 400 });
        },
        generateContent: async () => ({}),
      },
    };
    await expect(google({ id: "g", apiKey: "k", model: "m", client: bad }).chat([{ role: "user", content: "hi" }], [], new AbortController().signal)).rejects.toThrow(/API Key 无效/);
  });

  it("probeKey(google)：走 /v1beta/models，过滤出支持 generateContent 的模型并给展示名", async () => {
    let called: { url: string; headers: any } | undefined;
    vi.stubGlobal("fetch", async (url: any, init: any) => {
      called = { url: String(url), headers: init?.headers };
      return new Response(
        JSON.stringify({
          models: [
            { name: "models/gemini-2.5-flash", displayName: "Gemini 2.5 Flash", supportedGenerationMethods: ["generateContent", "countTokens"] },
            { name: "models/text-embedding-004", supportedGenerationMethods: ["embedContent"] },
            { name: "models/gemini-2.5-pro", supportedGenerationMethods: ["generateContent"] },
          ],
        }),
        { status: 200 },
      );
    });
    const r = await probeKey({ type: "google", apiKey: "k-test" });
    expect(r.ok).toBe(true);
    expect(r.models).toEqual(["gemini-2.5-flash", "gemini-2.5-pro"]);
    expect(r.labels).toEqual({ "gemini-2.5-flash": "Gemini 2.5 Flash" });
    expect(called!.url).toBe("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000");
    expect(called!.headers).toMatchObject({ "x-goog-api-key": "k-test" });

    vi.stubGlobal("fetch", async () => new Response("{}", { status: 403 }));
    const bad = await probeKey({ type: "google", apiKey: "k-test" });
    expect(bad).toMatchObject({ ok: false, error: "API Key 无效或没有权限" });

    // 自定义 baseURL 带 /v1beta 不重复拼
    vi.stubGlobal("fetch", async (url: any) => {
      called = { url: String(url), headers: undefined };
      return new Response(JSON.stringify({ models: [{ name: "models/gemini-2.5-flash" }] }), { status: 200 });
    });
    await probeKey({ type: "google", apiKey: "k-test", baseURL: "https://proxy.example.com/v1beta" });
    expect(called!.url).toBe("https://proxy.example.com/v1beta/models?pageSize=1000");
  });
});
