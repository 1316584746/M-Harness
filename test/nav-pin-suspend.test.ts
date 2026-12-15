import { describe, expect, it } from "vitest";
import { splitPinnedSuspended, splitSessionNav } from "../desktop/renderer/src/lib/navList";

describe("侧边栏置顶 / 挂起", () => {
  it("任务：置顶单独一栏，挂起不进进行中时间分组", () => {
    const list = [
      { id: "a", updated: 10 },
      { id: "b", pinned: true, pinnedAt: 2, updated: 9 },
      { id: "c", pinned: true, pinnedAt: 5, updated: 8 },
      { id: "d", suspended: true, updated: 20 },
      { id: "e", done: true, updated: 7 },
      { id: "f", pinned: true, suspended: true, updated: 6 }, // 挂起优先，不进置顶
    ];
    const n = splitPinnedSuspended(list);
    expect(n.pinned.map(t => t.id)).toEqual(["c", "b"]);
    expect(n.open.map(t => t.id)).toEqual(["a"]);
    expect(n.suspended.map(t => t.id)).toEqual(["d", "f"]);
    expect(n.done.map(t => t.id)).toEqual(["e"]);
  });

  it("对话：置顶 / 进行中 / 挂起三分开", () => {
    const list = [
      { id: "1", updated: 3 },
      { id: "2", pinned: true, pinnedAt: 1, updated: 2 },
      { id: "3", suspended: true, updated: 9 },
      { id: "4", pinned: true, pinnedAt: 9, updated: 1 },
    ];
    const n = splitSessionNav(list);
    expect(n.pinned.map(s => s.id)).toEqual(["4", "2"]);
    expect(n.open.map(s => s.id)).toEqual(["1"]);
    expect(n.suspended.map(s => s.id)).toEqual(["3"]);
  });
});
