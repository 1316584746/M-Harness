import { describe, expect, it } from "vitest";
import { briefSegs, type FlowSeg } from "../desktop/renderer/src/lib/flow";

const tool = { kind: "tool", at: 1, name: "read", arg: "", status: "ok" } as const;
const long = "产物正文".repeat(100);

describe("briefSegs：推进动作的事件流不重复贴整份产物", () => {
  it("跑完后：最后只有文字没有步骤的那段（就是产物）去掉，前面的简短说明保留", () => {
    const segs: FlowSeg[] = [
      { at: 1, say: "读建表脚本", items: [tool] },
      { at: 2, say: long, items: [] },
    ];
    const r = briefSegs(segs, false);
    expect(r).toHaveLength(1);
    expect(r[0].say).toBe("读建表脚本");
  });

  it("运行中：正在写的长文字显示成「正在写全文，完成后在左侧看」，不贴原文", () => {
    const r = briefSegs([{ at: 1, say: long, items: [] }], true);
    expect(r[0].say).toContain("正在写全文");
    expect(r[0].say).not.toContain("产物正文");
  });

  it("中间段的关键思考保留完整句子，不从半句话截断", () => {
    const thinking = "接口在 OrderConsumer 里，现有逻辑按当前时间加 30 天过期，所以必须同步改成加 60 天。基数是 stage_rule_time，Redis 标记仍是 MODIFIED 时会丢掉非空值，这个坑方案里没写。后面还有一大段展开分析，继续补充背景、边界和各表的影响范围细节。".repeat(2);
    const r = briefSegs([{ at: 1, say: thinking, items: [tool] }, { at: 2, say: "再查接口", items: [tool] }], false);
    expect(r[0].say).toContain("必须同步改成加 60 天。");
    expect(r[0].say!.length).toBeLessThanOrEqual(160);
    expect(r[0].say!.endsWith("。")).toBe(true);
  });

  it("中间夹着的长说明截成一行，短说明原样保留", () => {
    const segs: FlowSeg[] = [
      { at: 1, say: long, items: [tool] },
      { at: 2, say: "再查接口", items: [tool] },
    ];
    const r = briefSegs(segs, false);
    expect(r[0].say!.length).toBeLessThan(80);
    expect(r[0].say!.endsWith("…")).toBe(true);
    expect(r[1].say).toBe("再查接口");
  });

  it("带标题的产物段（外部 Agent 流式吐的全文）：不管长短都不往对话区贴，工具过程保留", () => {
    const segs: FlowSeg[] = [
      { at: 1, say: "# 方案设计\n第一章：背景。", items: [tool] },
      { at: 2, say: "再查接口", items: [tool] },
    ];
    const r = briefSegs(segs, false);
    expect(r[0].say).toBeUndefined();
    expect(r[0].items).toHaveLength(1);
    expect(r[1].say).toBe("再查接口");
    // 没有工具的纯产物段（不在尾部）整段去掉；运行中在尾部显示撰写中占位
    const mid: FlowSeg[] = [
      { at: 1, say: "## 接口清单\n字段如下。", items: [] },
      { at: 2, say: "继续核对", items: [tool] },
    ];
    expect(briefSegs(mid, false)).toHaveLength(1);
    const running = briefSegs([{ at: 1, say: "# 方案\n刚写了一节。", items: [] }], true);
    expect(running[0].say).toContain("正在写全文");
  });

  it("没有文字的段落原样保留", () => {
    expect(briefSegs([{ at: 1, items: [tool] }], false)).toHaveLength(1);
  });
});
