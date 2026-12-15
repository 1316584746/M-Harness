import { describe, expect, it } from "vitest";
import { assistantFromOpenAIMessage, textOf } from "../src/models/openai-compat";

describe("openai-compat 正文抽取", () => {
  it("普通 content 字符串", () => {
    expect(assistantFromOpenAIMessage({ role: "assistant", content: "你好" })).toEqual({
      role: "assistant",
      content: "你好",
    });
  });

  it("智谱：content 空、只有 reasoning_content → 用思考链顶上，避免界面空白", () => {
    const m = assistantFromOpenAIMessage({
      role: "assistant",
      content: "",
      reasoning_content: "先分析再回答：答案是 42",
    });
    expect(m.content).toBe("先分析再回答：答案是 42");
    expect(m.reasoning).toBe("先分析再回答：答案是 42");
  });

  it("content 与 reasoning_content 都有 → 界面用 content，保留 reasoning 供回传", () => {
    const m = assistantFromOpenAIMessage({
      role: "assistant",
      content: "最终答案",
      reasoning_content: "思考过程……",
    });
    expect(m.content).toBe("最终答案");
    expect(m.reasoning).toBe("思考过程……");
  });

  it("content 为 null 时也能吃 reasoning_content", () => {
    expect(assistantFromOpenAIMessage({ content: null, reasoning_content: "只有思考" }).content).toBe("只有思考");
  });

  it("多模态 content parts 数组拼成文本", () => {
    expect(textOf([{ type: "text", text: "A" }, { type: "text", text: "B" }])).toBe("A\nB");
    expect(assistantFromOpenAIMessage({ content: [{ type: "text", text: "分段" }] }).content).toBe("分段");
  });
});
