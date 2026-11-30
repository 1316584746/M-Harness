import { describe, expect, it } from "vitest";
import { describeMessage } from "../src/models/cursor-sdk";
import { buildFlow } from "../desktop/renderer/src/lib/flow";
import { buildRunView } from "../desktop/renderer/src/lib/steps";
import { ProgressText } from "../src/channels/stream";

const delta = (text: string) => ({ type: "assistant", message: { content: [{ type: "text", text }] } });
const p = (line: string, kind?: string) => ({ type: "agent_progress", line, ...(kind ? { kind } : {}) }) as any;

describe("流式回复里纯空白的片段（换行）不能丢", () => {
  it("describeMessage：只有换行 / 空格的文字和思考片段也要交出去", () => {
    expect(describeMessage(delta("\n\n"))).toEqual([["\n\n", "text"]]);
    expect(describeMessage(delta(" "))).toEqual([[" ", "text"]]);
    expect(describeMessage({ type: "thinking", text: "\n" })).toEqual([["\n", "thinking"]]);
    expect(describeMessage(delta(""))).toEqual([]);
  });

  it("buildFlow：增量拼起来保留段落和列表，markdown 才能渲染", () => {
    const pieces = ["## 必须先改", "\n\n", "**1. 支付链接**", "\n\n", "- a", "\n", "- b"];
    const segs = buildFlow(pieces.map(x => p(x, "text")), undefined, 1);
    expect(segs).toHaveLength(1);
    expect(segs[0].say).toBe("## 必须先改\n\n**1. 支付链接**\n\n- a\n- b");
  });

  it("buildFlow：开头 / 工具调用之后的纯空白不会单独起一段，也不开空的思考行", () => {
    const segs = buildFlow([p("\n", "text"), p("\n", "thinking"), p("🔧 shell {\"command\":\"ls\"}", "tool"), p("\n\n", "text"), p("好了", "text")], undefined, 1);
    expect(segs.map(s => s.say)).toEqual([undefined, "好了"]);
    expect(segs[0].items.map(i => i.kind)).toEqual(["tool"]);
  });

  it("运行视图：纯空白不会变成一行日志，也不会把「正在做什么」冲成空白", () => {
    const v = buildRunView([p("读取文件", "text"), p("\n\n", "text"), p("\n", "thinking")]);
    expect(v.log.map(l => l.text)).toEqual(["读取文件"]);
    expect(v.activity).toBeTruthy();
  });

  it("飞书进度：回答里的换行保留", () => {
    const pt = new ProgressText();
    for (const x of ["第一段", "\n\n", "第二段"]) pt.feed({ type: "agent_progress", line: x, kind: "text" } as any);
    expect(pt.feed({ type: "agent_progress", line: "", kind: "text" } as any)).toBeUndefined();
    expect(pt.meta()).toBeDefined();
  });
});
