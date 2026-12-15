import { describe, expect, it } from "vitest";
import {
  assistantFromAnthropicBlocks,
  assistantFromOpenAIMessage,
  displayText,
  extractAnswerFromReasoning,
  materializeAssistantMessage,
  textOf,
} from "../src/models/reply-text";

describe("各协议正文抽取（不按厂商特判）", () => {
  it("OpenAI 兼容：普通 content", () => {
    expect(assistantFromOpenAIMessage({ role: "assistant", content: "你好" })).toEqual({
      role: "assistant",
      content: "你好",
    });
  });

  it("OpenAI 兼容：content 空、只有 reasoning_content → 正文仍空，思考单独放（不当整篇回复）", () => {
    const m = assistantFromOpenAIMessage({
      role: "assistant",
      content: "",
      reasoning_content: "So I need to:\n1. 先查文档\n2. 再改代码\n\n最终结论：应改三个邮件变量",
    });
    expect(m.content).toBe("");
    expect(m.reasoning).toContain("So I need to");
    expect(displayText(m)).toBe("应改三个邮件变量");
  });

  it("OpenAI 兼容：reasoning 字段；很短的规划草稿 → 提示去看工作过程", () => {
    const m = assistantFromOpenAIMessage({ content: null, reasoning: "So I need to fetch the wiki again." });
    expect(m.content).toBe("");
    expect(displayText(m)).toContain("只有思考过程");
  });

  it("OpenAI 兼容：content 里的 think 标签拆到 reasoning，外面当正文", () => {
    const m = assistantFromOpenAIMessage({
      content: "<think>先分析需求</think>\n\n已按下游方案改完三处，并同步飞书。",
    });
    expect(m.reasoning).toContain("先分析需求");
    expect(m.content).toContain("已按下游方案改完");
    expect(displayText(m)).toContain("已按下游方案改完");
  });

  it("OpenAI 兼容：只有长思考、无结论标记 → 用末段当可见回复，避免空白", () => {
    const reasoning =
      "先看下游文档结构。\n\n对照我们的章节，发现有三处要改：目标、边界、里程碑。\n\n建议按下游口径改「方案目标」一节，并同步飞书文档链接与版本号。";
    const m = assistantFromOpenAIMessage({ content: "", reasoning_content: reasoning });
    expect(m.content).toBe("");
    expect(displayText(m)).toMatch(/方案目标|飞书/);
  });

  it("OpenAI 兼容：content 与 reasoning_content 都有 → 界面只用 content", () => {
    const m = assistantFromOpenAIMessage({
      role: "assistant",
      content: "最终答案",
      reasoning_content: "思考过程……",
    });
    expect(m.content).toBe("最终答案");
    expect(m.reasoning).toBe("思考过程……");
    expect(displayText(m)).toBe("最终答案");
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
    expect(displayText(m)).toBe("结论");
  });

  it("Anthropic：只有 thinking → 正文空；有结论标记才能抽出 display", () => {
    const m = assistantFromAnthropicBlocks([
      { type: "thinking", thinking: "先分析…\n\n结论：装 0.2.37", signature: "s" },
    ]);
    expect(m.content).toBe("");
    expect(extractAnswerFromReasoning(m.reasoning!)).toBe("装 0.2.37");
    expect(displayText(m)).toBe("装 0.2.37");
  });

  it("materialize：终局把思考结论写入 content；中途不提升", () => {
    const raw = assistantFromOpenAIMessage({
      content: "",
      reasoning_content: "分析中。\n\n结论：改三处并同步飞书。",
    });
    expect(materializeAssistantMessage(raw, { promote: true }).content).toContain("改三处");
    expect(materializeAssistantMessage(raw, { promote: false }).content).toBe("");
  });
});
