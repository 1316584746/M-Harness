import { describe, expect, it } from "vitest";
import { describeMessage } from "../src/models/cursor-sdk";

describe("describeMessage：工具调用要带上参数", () => {
  it("只来了 completed 也会先补一行「🔧 名字 参数」，界面才知道读了哪个文件", () => {
    const seen = new Set<string>();
    const out = describeMessage({ type: "tool_call", call_id: "c1", name: "read", status: "completed", args: { path: "a/B.java" }, result: "ok" }, seen);
    expect(out.map(x => x[0])).toEqual(['🔧 read {"path":"a/B.java"}', "   ✓ read → ok"]);
  });

  it("running 先发过的，completed 不再重复发起行", () => {
    const seen = new Set<string>();
    const a = describeMessage({ type: "tool_call", call_id: "c2", name: "grep", status: "running", args: { pattern: "x" } }, seen);
    const b = describeMessage({ type: "tool_call", call_id: "c2", name: "grep", status: "completed", args: { pattern: "x" }, result: "3 matches" }, seen);
    expect(a.map(x => x[0])).toEqual(['🔧 grep {"pattern":"x"}']);
    expect(b.map(x => x[0])).toEqual(["   ✓ grep → 3 matches"]);
  });

  it("assistant 里的 tool_use 发过的，后面的 tool_call 不再重复", () => {
    const seen = new Set<string>();
    describeMessage({ type: "assistant", message: { content: [{ type: "tool_use", id: "c3", name: "shell", input: { command: "ls" } }] } }, seen);
    const out = describeMessage({ type: "tool_call", call_id: "c3", name: "shell", status: "completed", args: { command: "ls" }, result: "a" }, seen);
    expect(out.map(x => x[0])).toEqual(["   ✓ shell → a"]);
  });

  it("ask_user 的参数和回答放宽截断：长问题/长回答完整保留（要在对话里回显问答）", () => {
    const seen = new Set<string>();
    const longQ = "问".repeat(900);
    const longA = "答".repeat(900);
    const a = describeMessage({ type: "tool_call", call_id: "k1", name: "ask_user", status: "running", args: { questions: [{ question: longQ }] } }, seen);
    expect(a[0][0]).toContain(longQ);
    expect(a[0][0]).not.toContain("…");
    const b = describeMessage({ type: "tool_call", call_id: "k1", name: "ask_user", status: "completed", result: { answered: true, answers: [{ question: longQ, answer: longA }] } }, seen);
    expect(b[0][0]).toContain(longA);
    expect(b[0][0]).not.toContain("…");
  });

  it("MCP 包裹的 ask_user 结果（转义层）不按 600 截断：第二条回答不能丢", () => {
    // 2026-12-31 实证：结果被 MCP 包了一层 JSON 转义（\"answered\":），clip 在原文上匹配 "answered": 漏判，
    // 按 600 截断把第二条自定义回答切掉，记录卡只显示第一条
    const inner = JSON.stringify({
      answered: true,
      answers: [
        { question: "全链路标准先从哪章返工？" + "补".repeat(120), picked: ["按00顺序逐章返工"], answer: "按00顺序逐章返工" },
        { question: "全链路追到哪一层为止？" + "补".repeat(120), picked: ["一直追到最终源头"], text: "需要知道整体链路，因为花果是中间服务，业务逻辑不是很详细，需要全链路", answer: "一直追到最终源头；需要知道整体链路，因为花果是中间服务，业务逻辑不是很详细，需要全链路" },
      ],
    });
    const result = { status: "success", value: { content: [{ text: { text: inner } }] } };
    const out = describeMessage({ type: "tool_call", call_id: "k2", name: "mcp", status: "completed", result }, new Set());
    const line = out.map(x => x[0]).find(x => x.includes("✓")) ?? "";
    expect(line).toContain("一直追到最终源头");
    expect(line).toContain("需要知道整体链路，因为花果是中间服务");
    expect(line).not.toContain("…");
  });

  it("没有 seen 时（旧调用方式）行为不崩", () => {
    expect(describeMessage({ type: "tool_call", name: "shell", status: "error", result: "boom" }).map(x => x[1])).toEqual(["error"]);
  });
});

describe("describeMessage：怪异形状的事件跳过不抛错", () => {
  it("字段类型不对的事件返回空、不炸掉整轮（SDK 版本漂移兜底）", () => {
    expect(describeMessage({ type: "task", text: 123 })).toEqual([]);
    expect(describeMessage({ type: "assistant", message: { content: 42 } })).toEqual([]);
    expect(describeMessage(null)).toEqual([]);
    expect(describeMessage({ type: "task", text: "你好" })).toEqual([["你好", "status"]]);
  });
});
