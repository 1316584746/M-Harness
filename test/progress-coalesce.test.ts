import { afterEach, describe, expect, it, vi } from "vitest";
import { coalesceProgress } from "../src/core/progress";
import type { HarnessEvent } from "../src/core/types";

describe("coalesceProgress", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("同类 thinking/text 增量合并后再发；status 立刻发", () => {
    vi.useFakeTimers();
    const got: HarnessEvent[] = [];
    const p = coalesceProgress(e => got.push(e), 50);
    p.push("先", "thinking");
    p.push("想", "thinking");
    expect(got).toEqual([]);
    vi.advanceTimersByTime(50);
    expect(got).toEqual([{ type: "agent_progress", line: "先想", kind: "thinking" }]);

    p.push("正", "text");
    p.push("文", "text");
    p.push("准备中", "status");
    // status 会先 flush 正文，再立刻发自己
    expect(got.slice(-2)).toEqual([
      { type: "agent_progress", line: "正文", kind: "text" },
      { type: "agent_progress", line: "准备中", kind: "status" },
    ]);
  });

  it("flush 立刻倒出缓冲", () => {
    const got: HarnessEvent[] = [];
    const p = coalesceProgress(e => got.push(e), 5000);
    p.push("a", "text");
    p.flush();
    expect(got).toEqual([{ type: "agent_progress", line: "a", kind: "text" }]);
  });
});
