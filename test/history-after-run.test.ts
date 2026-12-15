import { describe, expect, it } from "vitest";
import { historyAfterRun, sanitizeIncompleteToolPairs, shouldPersistRunHistory } from "../src/core/context";
import type { Msg } from "../src/core/types";

const user = (content: string): Msg => ({ role: "user", content });
const asst = (content: string, toolCalls?: Msg["toolCalls"]): Msg => ({
  role: "assistant",
  content,
  ...(toolCalls ? { toolCalls } : {}),
});
const tool = (id: string, content: string): Msg => ({ role: "tool", toolCallId: id, content });

describe("中断后续跑：历史要留下进度", () => {
  it("final / max_steps 一定写入", () => {
    const msgs = [user("q"), asst("答")];
    expect(shouldPersistRunHistory("final", msgs)).toBe(true);
    expect(shouldPersistRunHistory("max_steps", msgs)).toBe(true);
    expect(historyAfterRun("final", msgs, [])).toEqual(msgs);
  });

  it("aborted / error：有工具过程才写入，空中断保持原历史", () => {
    const prev = [user("旧")];
    expect(shouldPersistRunHistory("aborted", [user("q")])).toBe(false);
    expect(historyAfterRun("aborted", [user("q")], prev)).toBe(prev);

    const withTools = [
      user("q"),
      asst("", [{ id: "c1", name: "read_file", args: { path: "a.ts" } }]),
      tool("c1", "file body"),
    ];
    expect(shouldPersistRunHistory("aborted", withTools)).toBe(true);
    expect(historyAfterRun("aborted", withTools, prev)).toEqual(withTools);
    expect(shouldPersistRunHistory("error", withTools)).toBe(true);
  });

  it("sanitize：丢掉末尾半截 toolCalls（还没有任何 tool 结果）", () => {
    const half = [
      user("q"),
      asst("先读", [{ id: "c1", name: "read_file", args: { path: "a.ts" } }]),
      tool("c1", "ok"),
      asst("", [{ id: "c2", name: "read_file", args: { path: "b.ts" } }]), // 中断在发起后、执行前
    ];
    expect(sanitizeIncompleteToolPairs(half)).toEqual([
      user("q"),
      asst("先读", [{ id: "c1", name: "read_file", args: { path: "a.ts" } }]),
      tool("c1", "ok"),
    ]);
  });

  it("sanitize：tool 结果数量少于 toolCalls 时整组丢掉", () => {
    const partial = [
      user("q"),
      asst("", [
        { id: "c1", name: "read_file", args: { path: "a.ts" } },
        { id: "c2", name: "read_file", args: { path: "b.ts" } },
      ]),
      tool("c1", "only one"),
    ];
    expect(sanitizeIncompleteToolPairs(partial)).toEqual([user("q")]);
  });
});
