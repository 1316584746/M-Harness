import { describe, expect, it } from "vitest";
import { assistantFromAnthropicBlocks, assistantFromOpenAIMessage, textOf } from "../src/models/reply-text";

describe("各协议正文抽取（不按厂商特判）", () => {
  it("OpenAI 兼容：普通 content", () => {
    expect(assistantFromOpenAIMessage({ role: "assistant", content: "你好" })).toEqual({
      role: "assistant",
      content: "你好",
    });
  });

  it("OpenAI 兼容：content 空、只有 reasoning_content → 顶上（DeepSeek / 智谱 / 通义等）", () => {
    const m = assistantFromOpenAIMessage({
      role: "assistant",
      content: "",
      reasoning_content: "先分析再回答：答案是 42",
    });
    expect(m.content).toBe("先分析再回答：答案是 42");
    expect(m.reasoning).toBe("先分析再回答：答案是 42");
  });

  it("OpenAI 兼容：reasoning 字段（部分中转）", () => {
    expect(assistantFromOpenAIMessage({ content: null, reasoning: "只有思考" }).content).toBe("只有思考");
  });

  it("OpenAI 兼容：content 与 reasoning_content 都有 → 界面用 content", () => {
    const m = assistantFromOpenAIMessage({
      role: "assistant",
      content: "最终答案",
      reasoning_content: "思考过程……",
    });
    expect(m.content).toBe("最终答案");
    expect(m.reasoning).toBe("思考过程……");
  });

  it("OpenAI 兼容：content parts 数组；thinking part 进 reasoning", () => {
    expect(textOf([{ type: "text", text: "A" }, { type: "text", text: "B" }])).toBe("A\nB");
    const m = assistantFromOpenAIMessage({
      content: [
        { type: "reasoning", text: "想一下" },
        { type: "text", text: "分段" },
      ],
    });
    expect(m.content).toBe("分段");
    expect(m.reasoning).toBe("想一下");
  });

  it("Anthropic：只有 text", () => {
    expect(assistantFromAnthropicBlocks([{ type: "text", text: "你好" }]).content).toBe("你好");
  });

  it("Anthropic：thinking + text → 界面用 text，思考块保留回传", () => {
    const m = assistantFromAnthropicBlocks([
      { type: "thinking", thinking: "分析中…", signature: "sig" },
      { type: "text", text: "结论" },
    ]);
    expect(m.content).toBe("结论");
    expect(m.reasoning).toBe("分析中…");
    expect(m.contentBlocks).toEqual([{ type: "thinking", thinking: "分析中…", signature: "sig" }]);
  });

  it("Anthropic：只有 thinking、没有 text → 用思考顶上，避免空白", () => {
    const m = assistantFromAnthropicBlocks([{ type: "thinking", thinking: "还没写出正文就被截断", signature: "s" }]);
    expect(m.content).toBe("还没写出正文就被截断");
    expect(m.reasoning).toBe("还没写出正文就被截断");
    expect(m.contentBlocks).toHaveLength(1);
  });
});
