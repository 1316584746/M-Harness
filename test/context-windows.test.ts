import { describe, expect, it } from "vitest";
import { contextWindowFor } from "../src/models/context-windows";

describe("每模型上下文窗口", () => {
  it("认得主流模型、顺序正确（4.1 在 4 前、Muse 常规 200k）", () => {
    expect(contextWindowFor("claude-sonnet-4-5")).toBe(200_000);
    expect(contextWindowFor("gpt-5")).toBe(400_000);
    expect(contextWindowFor("gpt-4.1-mini")).toBe(1_000_000);
    expect(contextWindowFor("gpt-4o")).toBe(128_000);
    expect(contextWindowFor("gpt-3.5-turbo")).toBe(16_384);
    expect(contextWindowFor("glm-5.3-flash")).toBe(200_000);
    expect(contextWindowFor("deepseek-chat")).toBe(128_000);
    expect(contextWindowFor("gemini-2.5-pro")).toBe(1_000_000);
  });

  it("1m 版本的 Muse 走 100 万；openrouter 前缀剥掉再认；大小写不敏感", () => {
    expect(contextWindowFor("claude-sonnet-4-5[1m]")).toBe(1_000_000);
    expect(contextWindowFor("anthropic/claude-opus-4-1")).toBe(200_000);
    expect(contextWindowFor("OpenAI/GPT-5")).toBe(400_000);
  });

  it("认不出来的回 undefined（调用方回退到配置预算），不猜", () => {
    expect(contextWindowFor("some-random-model")).toBeUndefined();
    expect(contextWindowFor(undefined)).toBeUndefined();
    expect(contextWindowFor("")).toBeUndefined();
  });
});
