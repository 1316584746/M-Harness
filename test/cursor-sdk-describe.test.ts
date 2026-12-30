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
