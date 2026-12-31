import { describe, expect, it } from "vitest";
import { slim, slimEvents } from "../desktop/renderer/src/lib/sessionSlim";
import type { HarnessEvent } from "../src/core/types";

describe("会话存档瘦身", () => {
  it("已结束轮次丢掉流式 agent_progress，保留 model_reply", () => {
    const events: HarnessEvent[] = [
      { type: "agent_progress", kind: "thinking", line: "想".repeat(500) },
      { type: "agent_progress", kind: "text", line: "一段正文" },
      { type: "model_reply", step: 1, ms: 1, tokens: 1, reply: { message: { role: "assistant", content: "结论", reasoning: "x".repeat(9000) } } },
      { type: "done", reason: "final", text: "结论" },
    ];
    const slimmed = slimEvents(events, false);
    expect(slimmed.some(e => e.type === "agent_progress")).toBe(false);
    expect(slimmed.some(e => e.type === "model_reply")).toBe(true);
    const mr = slimmed.find(e => e.type === "model_reply") as Extract<HarnessEvent, { type: "model_reply" }>;
    expect(mr.reply.message.reasoning!.length).toBeLessThanOrEqual(4000);
  });

  it("运行中合并连续同 kind 的 progress", () => {
    const events: HarnessEvent[] = [
      { type: "agent_progress", kind: "text", line: "你好" },
      { type: "agent_progress", kind: "text", line: "世界" },
      { type: "agent_progress", kind: "thinking", line: "想" },
    ];
    const slimmed = slimEvents(events, true);
    expect(slimmed).toHaveLength(2);
    expect(slimmed[0]).toMatchObject({ type: "agent_progress", kind: "text", line: "你好世界" });
  });

  it("运行中不合并工具行：🔧 发起与 ✓ 完成各占一行，界面才配得上对（问答卡靠它回显）", () => {
    const events: HarnessEvent[] = [
      { type: "agent_progress", kind: "tool", line: '🔧 ask_user {"questions":[{"question":"选哪个？"}]}' },
      { type: "agent_progress", kind: "tool", line: '   ✓ ask_user → {"answered":true,"answers":[{"question":"选哪个？","answer":"B"}]}' },
      { type: "agent_progress", kind: "text", line: "你好" },
      { type: "agent_progress", kind: "text", line: "世界" },
    ];
    const slimmed = slimEvents(events, true);
    expect(slimmed.filter(e => e.type === "agent_progress" && e.kind === "tool")).toHaveLength(2);
    expect(slimmed.some(e => e.type === "agent_progress" && e.kind === "text" && e.line === "你好世界")).toBe(true);
  });

  it("已结束的轮次保留提问的发起/完成行当记录，其余工具行照常丢", () => {
    const events: HarnessEvent[] = [
      { type: "agent_progress", kind: "tool", line: '🔧 ask_user {"questions":[]}' },
      { type: "agent_progress", kind: "tool", line: '   ✓ ask_user → {"answered":true}' },
      { type: "agent_progress", kind: "tool", line: '🔧 read {"path":"a"}' },
    ];
    expect(slimEvents(events, false)).toHaveLength(2);
  });

  it("tool_result 超长存档截断，但 ask_user 的回答不截（问答记录要完整回显）", () => {
    const long = "答".repeat(20_000);
    const events: HarnessEvent[] = [
      { type: "tool_result", step: 1, name: "read_file", output: long, ms: 1 },
      { type: "tool_result", step: 2, name: "ask_user", output: long, ms: 1 },
    ];
    const slimmed = slimEvents(events, false);
    const byName = (n: string) => slimmed.find(e => e.type === "tool_result" && e.name === n) as Extract<HarnessEvent, { type: "tool_result" }> | undefined;
    expect(byName("read_file")?.output.length).toBeLessThan(long.length);
    expect(byName("ask_user")?.output).toBe(long);
  });

  it("slim 会话时压 history.reasoning", () => {
    const ss = [
      {
        id: "1",
        history: [{ role: "assistant" as const, content: "a", reasoning: "长".repeat(2000) }],
        turns: [
          {
            id: "a1",
            status: "done",
            events: [
              { type: "agent_progress" as const, kind: "text" as const, line: "碎片" },
              {
                type: "model_reply" as const,
                step: 1,
                ms: 1,
                tokens: 1,
                reply: { message: { role: "assistant" as const, content: "结论" } },
              },
            ],
          },
        ],
      },
    ];
    const out = slim(ss);
    expect(out[0]!.history![0]!.reasoning!.length).toBeLessThanOrEqual(1500);
    expect(out[0]!.turns[0]!.events.some(e => e.type === "agent_progress")).toBe(false);
  });
});
