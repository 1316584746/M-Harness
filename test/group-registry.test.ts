import { describe, expect, it } from "vitest";
import { GroupRegistry } from "../desktop/main/group-registry";
import type { TaskGroupBindingDTO } from "../desktop/shared/api";

// GroupRegistry 从 backend.ts 拆出（M6 通道分区第三块）：全量同步的过滤/排序/首绑口径不变，用 DTO 数组锁定
const dto = (over: Partial<TaskGroupBindingDTO> = {}): TaskGroupBindingDTO => ({
  groupId: "oc_1",
  taskId: "t1",
  title: "任务一",
  briefing: "说明",
  repos: ["repo-a"],
  updated: 100,
  ...over,
});

describe("GroupRegistry（拆自 backend 的群绑定登记）", () => {
  it("binding 只认同群第一个绑定的；siblings 收集同群全部标题；没绑的群返回空/undefined", () => {
    const r = new GroupRegistry();
    r.sync([dto(), dto({ taskId: "t2", title: "任务二", updated: 200 })]);
    expect(r.binding("oc_1")?.taskId).toBe("t1");
    expect(r.siblings("oc_1")).toEqual(["任务一", "任务二"]);
    expect(r.binding("oc_x")).toBeUndefined();
    expect(r.siblings("oc_x")).toEqual([]);
  });

  it("tasks 只留结构完整的（缺 taskId/title 的跳过），按 updated 倒序，字段归一化（repos 非数组→空、briefing 转字符串）", () => {
    const r = new GroupRegistry();
    r.sync([
      dto({ taskId: "old", title: "旧", updated: 10 }),
      dto({ taskId: "new", title: "新", updated: 999, groupId: "", repos: "坏数据" as never, briefing: 42 as never }),
      dto({ taskId: "", title: "缺id" }),
      dto({ taskId: "notitle", title: undefined as never }),
      null as never,
    ]);
    expect(r.tasks().map(t => t.taskId)).toEqual(["new", "old"]);
    expect(r.tasks()[0]).toMatchObject({ groupId: "", repos: [], briefing: "42" });
  });

  it("sync 是全量覆盖：旧绑定不在新列表里就消失", () => {
    const r = new GroupRegistry();
    r.sync([dto()]);
    expect(r.binding("oc_1")?.taskId).toBe("t1");
    r.sync([dto({ groupId: "oc_2", taskId: "t9", title: "换群了" })]);
    expect(r.binding("oc_1")).toBeUndefined();
    expect(r.binding("oc_2")?.taskId).toBe("t9");
    expect(r.tasks().map(t => t.taskId)).toEqual(["t9"]);
  });

  it("binding 带上同步过来的完整字段（reply/provider/model 与 repos 原样）", () => {
    const r = new GroupRegistry();
    r.sync([dto({ reply: "whole", provider: "p1", model: "m1", repos: ["r1", "r2"] })]);
    expect(r.binding("oc_1")).toMatchObject({ reply: "whole", provider: "p1", model: "m1", repos: ["r1", "r2"] });
  });
});
