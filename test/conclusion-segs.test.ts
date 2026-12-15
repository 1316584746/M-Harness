import { describe, expect, it } from "vitest";
import { conclusionSegs, type FlowSeg } from "../desktop/renderer/src/lib/flow";

const tool = (at: number, name = "read") =>
  ({ kind: "tool" as const, at, name, arg: "f.ts", status: "ok" as const });

describe("conclusionSegs：中间旁白收进工作过程，只留最后结论", () => {
  it("多段旁白 + 工具后跟纯结论：前面合并成一段过程，结论单独展示", () => {
    const segs: FlowSeg[] = [
      { at: 1, say: "先去文档里找 H5", items: [tool(1)] },
      { at: 2, say: "再看 4.6 花果请假", items: [tool(2), tool(3, "grep")] },
      { at: 3, say: "## 结论\n\nH5 需要 confirm=true", items: [] },
    ];
    const r = conclusionSegs(segs, false);
    expect(r).toHaveLength(2);
    expect(r[0].say).toBeUndefined();
    expect(r[0].items.filter(x => x.kind === "think").map(x => (x as { text: string }).text)).toEqual([
      "先去文档里找 H5",
      "再看 4.6 花果请假",
    ]);
    expect(r[0].items.filter(x => x.kind === "tool")).toHaveLength(3);
    expect(r[1].say).toBe("## 结论\n\nH5 需要 confirm=true");
    expect(r[1].items).toEqual([]);
  });

  it("运行中还在调工具：旁白全部收进过程，外面不露半截说明", () => {
    const segs: FlowSeg[] = [
      { at: 1, say: "查偏移 19300", items: [tool(1)] },
      { at: 2, say: "再取 35900", items: [tool(2)] },
    ];
    const r = conclusionSegs(segs, true);
    expect(r).toHaveLength(1);
    expect(r[0].say).toBeUndefined();
    expect(r[0].items.some(x => x.kind === "think")).toBe(true);
  });

  it("只有一段时不动，避免把唯一说明收没了", () => {
    const segs: FlowSeg[] = [{ at: 1, say: "直接回答", items: [tool(1)] }];
    expect(conclusionSegs(segs, false)).toEqual(segs);
  });
});
