import { describe, expect, it } from "vitest";
import { applyQueuedEdit, isQueuePaused, shouldAutoSendQueued } from "../desktop/renderer/src/lib/queueEdit";

describe("改排队中的消息", () => {
  it("只有文字：换成新的，前后空白去掉", () => {
    expect(applyQueuedEdit({ text: "写好了" }, "  写好了，给我入口  ")).toEqual({ text: "写好了，给我入口" });
  });

  it("空内容或没变化：原样返回，不改", () => {
    const m = { text: "原话", runInput: "上下文\n原话" };
    expect(applyQueuedEdit(m, "   ")).toBe(m);
    expect(applyQueuedEdit(m, "原话")).toBe(m);
  });

  it("发给 AI 的内容里前面带着上下文：只换那句话，上下文不动", () => {
    const m = { text: "查一下", runInput: "【库上下文】表 a 有 3 列\n查一下" };
    expect(applyQueuedEdit(m, "查一下订单表").runInput).toBe("【库上下文】表 a 有 3 列\n查一下订单表");
  });

  it("后面还跟着附加内容，或上下文里恰好也出现同样的话：换的是最后一处（用户那句）", () => {
    const m = { text: "继续", runInput: "任务说明：请继续\n\n继续\n\n已有产物" };
    expect(applyQueuedEdit(m, "继续做第二步").runInput).toBe("任务说明：请继续\n\n继续做第二步\n\n已有产物");
  });

  it("runInput 里找不到原话：runInput 保持不变，文字照改", () => {
    const m = { text: "a", runInput: "完全不同" };
    const r = applyQueuedEdit(m, "b");
    expect(r.text).toBe("b");
    expect(r.runInput).toBe("完全不同");
  });

  it("没有 runInput：不会凭空造出来", () => {
    expect("runInput" in applyQueuedEdit({ text: "a" }, "b")).toBe(false);
  });
});

describe("排队消息出队时机：正常完成才自动发，中止/出错保留", () => {
  it("只有正常完成（final）才自动发下一条", () => {
    expect(shouldAutoSendQueued("final")).toBe(true);
    expect(shouldAutoSendQueued("aborted")).toBe(false);
    expect(shouldAutoSendQueued("error")).toBe(false);
    expect(shouldAutoSendQueued(undefined)).toBe(false);
  });

  it("中止/出错后队列保留（paused）：没正常完成、有排队、当前没跑才提示", () => {
    expect(isQueuePaused("aborted", 2, false)).toBe(true);
    expect(isQueuePaused("error", 1, false)).toBe(true);
    expect(isQueuePaused("final", 2, false)).toBe(false);
    expect(isQueuePaused("aborted", 0, false)).toBe(false);
    expect(isQueuePaused("aborted", 2, true)).toBe(false);
    expect(isQueuePaused(undefined, 2, false)).toBe(false);
  });
});
