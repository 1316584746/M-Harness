import { describe, expect, it } from "vitest";
import { withHide } from "../desktop/main/hide-windows";

describe("withHide：子进程默认不弹控制台窗口", () => {
  it("没传选项就补一个；放在回调前面", () => {
    expect(withHide(["git", ["status"]])).toEqual(["git", ["status"], { windowsHide: true }]);
    expect(withHide(["git"])).toEqual(["git", { windowsHide: true }]);
    const cb = () => {};
    expect(withHide(["dir", cb])).toEqual(["dir", { windowsHide: true }, cb]);
    expect(withHide(["git", ["log"], cb])).toEqual(["git", ["log"], { windowsHide: true }, cb]);
  });

  it("传了选项：没写 windowsHide 就补 true，写了（包括 false）不改，也不改原对象", () => {
    const o = { cwd: "x" };
    expect(withHide(["git", ["a"], o])).toEqual(["git", ["a"], { cwd: "x", windowsHide: true }]);
    expect(o).toEqual({ cwd: "x" });
    expect(withHide(["git", { windowsHide: false }])).toEqual(["git", { windowsHide: false }]);
    expect(withHide(["git", ["a"], { windowsHide: true, shell: true }])).toEqual(["git", ["a"], { windowsHide: true, shell: true }]);
  });
});
