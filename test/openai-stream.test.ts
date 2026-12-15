import { describe, expect, it } from "vitest";
import { OpenAIStreamAccumulator } from "../src/models/openai-stream";
import { applyThinkingRequest, detectOpenAICompat } from "../src/models/thinking-format";
import { streamNotSupported } from "../src/models/http";

describe("OpenAI 流式分流（content / reasoning / tools）", () => {
  it("delta.content → 正文；reasoning_content → 思考；不混进正文", () => {
    const acc = new OpenAIStreamAccumulator();
    const kinds: string[] = [];
    acc.push({ choices: [{ delta: { reasoning_content: "先想" } }] }, (t, k) => kinds.push(`${k}:${t}`));
    acc.push({ choices: [{ delta: { reasoning_content: "一下" } }] }, (t, k) => kinds.push(`${k}:${t}`));
    acc.push({ choices: [{ delta: { content: "结论" } }] }, (t, k) => kinds.push(`${k}:${t}`));
    expect(acc.reasoning).toBe("先想一下");
    expect(acc.content).toBe("结论");
    expect(kinds).toEqual(["thinking:先想", "thinking:一下", "text:结论"]);
  });

  it("同时有 reasoning_content 与 reasoning 时只认第一个字段，避免重复", () => {
    const acc = new OpenAIStreamAccumulator();
    acc.push({ choices: [{ delta: { reasoning_content: "A", reasoning: "A" } }] });
    acc.push({ choices: [{ delta: { reasoning_content: "B", reasoning: "B" } }] });
    expect(acc.reasoning).toBe("AB");
  });

  it("流式 tool_calls 按 index 拼 arguments", () => {
    const acc = new OpenAIStreamAccumulator();
    acc.push({
      choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "run_command", arguments: '{"c' } }] } }],
    });
    acc.push({
      choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'md":"ls"}' } }] } }],
    });
    expect(acc.toolCalls()).toEqual([{ id: "c1", name: "run_command", args: { cmd: "ls" } }]);
  });

  it("usage 落在末包", () => {
    const acc = new OpenAIStreamAccumulator();
    acc.push({ choices: [{ delta: { content: "x" } }], usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 } });
    expect(acc.usage).toEqual({ input: 3, output: 1, total: 4 });
  });

  it("最终帧只有 message、没有 delta 也能收下", () => {
    const acc = new OpenAIStreamAccumulator();
    acc.push({ choices: [{ message: { content: "整段", reasoning_content: "想过" }, finish_reason: "stop" }] });
    expect(acc.content).toBe("整段");
    expect(acc.reasoning).toBe("想过");
  });
});

describe("thinkingFormat 探测", () => {
  it("智谱 / DeepSeek / OpenRouter / OpenCode", () => {
    expect(detectOpenAICompat("https://open.bigmodel.cn/api/paas/v4").thinkingFormat).toBe("zai");
    expect(detectOpenAICompat("https://api.deepseek.com").requiresReasoningContentOnAssistantMessages).toBe(true);
    expect(detectOpenAICompat("https://openrouter.ai/api/v1").thinkingFormat).toBe("openrouter");
    expect(detectOpenAICompat("https://api.openai.com/v1").thinkingFormat).toBe("openai");
    const oc = detectOpenAICompat("https://opencode.ai/zen/v1", "deepseek-v4-flash-free");
    expect(oc.thinkingFormat).toBe("deepseek");
    expect(oc.requiresReasoningContentOnAssistantMessages).toBe(true);
    expect(oc.skipAutoThinkingRequest).toBe(true);
  });

  it("思考模型才补请求字段；extraBody 已有的不覆盖；OpenCode 不擅自开 thinking", () => {
    const body: Record<string, unknown> = { thinking: { type: "disabled" } };
    applyThinkingRequest(body, detectOpenAICompat("https://open.bigmodel.cn/api/paas/v4"), "glm-4.6");
    expect(body.thinking).toEqual({ type: "disabled" });

    const body2: Record<string, unknown> = {};
    applyThinkingRequest(body2, detectOpenAICompat("https://open.bigmodel.cn/api/paas/v4"), "glm-4.6");
    expect(body2.thinking).toEqual({ type: "enabled", clear_thinking: false });

    const body3: Record<string, unknown> = {};
    applyThinkingRequest(body3, detectOpenAICompat("https://api.deepseek.com"), "deepseek-chat");
    expect(body3.thinking).toBeUndefined();

    const body4: Record<string, unknown> = {};
    applyThinkingRequest(body4, detectOpenAICompat("https://opencode.ai/zen/v1", "deepseek-v4-flash"), "deepseek-v4-flash");
    expect(body4.thinking).toBeUndefined();
  });
});

describe("streamNotSupported", () => {
  it("识别空流与明确不支持", () => {
    expect(streamNotSupported(new Error("stream returned empty"))).toBe(true);
    expect(streamNotSupported(Object.assign(new Error("bad"), { bodyText: "streaming is not supported" }))).toBe(true);
    expect(streamNotSupported(new Error("401 invalid key"))).toBe(false);
  });
});
