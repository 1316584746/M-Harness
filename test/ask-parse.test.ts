import { describe, expect, it } from "vitest";
import { parseAsked } from "../desktop/renderer/src/lib/askParse";
import { buildFlow, isAskTool } from "../desktop/renderer/src/lib/flow";

const p = (line: string, kind?: string) => ({ type: "agent_progress", line, ...(kind ? { kind } : {}) }) as any;

describe("parseAsked", () => {
  it("完整对象：取出问题和回答", () => {
    const r = parseAsked({ questions: [{ question: "合进哪个分支？" }] }, JSON.stringify({ answered: true, answers: [{ question: "合进哪个分支？", answer: "master" }] }));
    expect(r.asked).toEqual(["合进哪个分支？"]);
    expect(r.result?.answers?.[0].answer).toBe("master");
  });

  it("事件流里被截断 / 转义的文本也能抠出回答", () => {
    const args = '{"questions":[{"id":"q1","question":"确认合进 master 并推送远端？","options":[{"id":"y","label":"确认"}';
    const out = '{"answered":true,"answers":[{"question":"确认合进 master 并推送远端？","answer":"确认"}]}';
    const r = parseAsked(args, out);
    expect(r.asked).toEqual(["确认合进 master 并推送远端？"]);
    expect(r.result?.answered).toBe(true);
    expect(r.result?.answers).toEqual([{ question: "确认合进 master 并推送远端？", answer: "确认" }]);
  });

  it("结果包了一层 content[].text 时先剥开", () => {
    const inner = JSON.stringify({ answered: true, answers: [{ question: "Q", answer: "A" }] });
    const r = parseAsked("{}", JSON.stringify({ content: [{ type: "text", text: inner }] }));
    expect(r.result?.answers).toEqual([{ question: "Q", answer: "A" }]);
  });

  it("结果尾部被截断（第二条答案没收尾）：已答完的保留，截断那条抠出已有部分，不整条丢弃", () => {
    // 复现 2026-12-31 实证形状：MCP 包裹的结果在第二条答案中间被截到 600 字
    const inner = JSON.stringify({
      answered: true,
      answers: [
        { question: "先从哪章返工？", picked: ["按00顺序逐章返工"], answer: "按00顺序逐章返工" },
        { question: "全链路追到哪一层为止？", picked: ["一直追到最终源头"], text: "需要知道整体链路，因为花果是中间服务，有些业务逻辑不是很详细，所以需要全链路的业务，这样才会更加的清晰", answer: "一直追到最终源头；需要知道整体链路，因为花果是中间服务，有些业务逻辑不是很详细，所以需要全链路的业务，这样才会更加的清晰" },
      ],
    });
    const wrapped = JSON.stringify({ status: "success", value: { content: [{ text: { text: inner } }] } });
    const truncated = wrapped.slice(0, 600) + "…";
    const r = parseAsked("{}", truncated);
    expect(r.result?.answered).toBe(true);
    expect(r.result?.answers).toHaveLength(2);
    expect(r.result?.answers?.[0]).toEqual({ question: "先从哪章返工？", answer: "按00顺序逐章返工" });
    expect(r.result?.answers?.[1].question).toBe("全链路追到哪一层为止？");
    expect(r.result?.answers?.[1].answer).toContain("一直追到最终源头；需要知道整体链路");
  });

  it("用户跳过：answered=false", () => {
    expect(parseAsked("{}", '{"answered":false}').result?.answered).toBe(false);
  });
});

describe("Cursor 经 MCP 调的 ask_user", () => {
  const args = JSON.stringify({ providerIdentifier: "custom-user-tools", toolName: "ask_user", args: { questions: [{ question: "选哪个？", options: ["A", "B"] }, { question: "要不要回滚？" }] } });
  const out = JSON.stringify({ status: "success", value: { content: [{ text: { text: JSON.stringify({ answered: true, answers: [{ question: "选哪个？", answer: "B" }, { question: "要不要回滚？", answer: "不要" }] }) } }] } });

  it("名字是 mcp、参数里 toolName 是 ask_user 的算提问", () => {
    expect(isAskTool("mcp", args)).toBe(true);
    expect(isAskTool("mcp", '{"providerIdentifier":"x","toolName":"read_file"}')).toBe(false);
    expect(isAskTool("shell", "ask_user")).toBe(false);
  });

  it("事件流合并后能取出问题和回答", () => {
    const segs = buildFlow([p(`🔧 mcp ${args}`, "tool"), p(`   ✓ mcp → ${out}`, "tool")], undefined);
    const tool = segs[0].items[0] as any;
    expect(tool.status).toBe("ok");
    const r = parseAsked(tool.arg, tool.output);
    expect(r.asked).toEqual(["选哪个？", "要不要回滚？"]);
    expect(r.result?.answers).toEqual([{ question: "选哪个？", answer: "B" }, { question: "要不要回滚？", answer: "不要" }]);
  });

  it("被截断的参数也能抠出问题", () => {
    expect(parseAsked(args.slice(0, 120) + "…", undefined).asked[0]).toContain("选哪个");
  });
});

describe("事件流里的提问", () => {
  it("ask_user 的调用和结果合并成一项，带上输出", () => {
    const segs = buildFlow(
      [
        p('🔧 custom-user-tools_ask_user {"questions":[{"question":"选哪个？"}]}', "tool"),
        p('   ✓ custom-user-tools_ask_user → {"answered":true,"answers":[{"question":"选哪个？","answer":"B"}]}', "tool"),
      ],
      undefined,
    );
    const tool = segs[0].items[0] as any;
    expect(tool.status).toBe("ok");
    const r = parseAsked(tool.arg, tool.output);
    expect(r.result?.answers?.[0].answer).toBe("B");
  });

  it("存档里拼成一行的「🔧 发起 ✓ 完成」也能配对并取出回答", () => {
    const segs = buildFlow([p('🔧 ask_user {"questions":[{"question":"选哪个？"}]}   ✓ ask_user → {"answered":true,"answers":[{"question":"选哪个？","answer":"B"}]}', "tool")], undefined);
    const tool = segs[0].items[0] as any;
    expect(tool.status).toBe("ok");
    const r = parseAsked(tool.arg, tool.output);
    expect(r.asked).toEqual(["选哪个？"]);
    expect(r.result?.answers?.[0].answer).toBe("B");
  });
});
