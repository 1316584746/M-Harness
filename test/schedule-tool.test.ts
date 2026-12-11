import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agentSafetyPrompt, AGENT_GUARDS } from "../src/prompt/agent-safety";
import { firedPrompt, MAX_PER_SESSION, ScheduleBook, scheduleTool, waitTool, type ScheduledItem } from "../src/tools/schedule";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("AI 设定时", () => {
  it("到点把留的话发回同一个对话；一次性的，触发后就没了", async () => {
    const fired: ScheduledItem[] = [];
    const book = new ScheduleBook(it => fired.push(it));
    const tool = scheduleTool(book, "s1");
    const r = JSON.parse(await tool.execute({ title: "查 CI", message: "看流水线是否通过", delay_minutes: 10 }));
    expect(r.ok).toBe(true);
    expect(book.list("s1")).toHaveLength(1);
    vi.advanceTimersByTime(9 * 60_000);
    expect(fired).toHaveLength(0);
    vi.advanceTimersByTime(61_000);
    expect(fired).toHaveLength(1);
    expect(fired[0]).toMatchObject({ sessionKey: "s1", title: "查 CI", message: "看流水线是否通过" });
    expect(book.list("s1")).toHaveLength(0);
    const text = firedPrompt(fired[0]);
    expect(text).toContain("[SCHEDULE_FIRED id=");
    expect(text).toContain("不是用户说话");
    expect(text).toContain("看流水线是否通过");
  });

  it("时间太近、太远、缺话、没有会话都拒绝", async () => {
    const book = new ScheduleBook(() => {});
    const t = scheduleTool(book, "s1");
    expect(JSON.parse(await t.execute({ message: "x", delay_minutes: 0.2 })).ok).toBe(false);
    expect(JSON.parse(await t.execute({ message: "x", delay_minutes: 60 * 24 * 8 })).ok).toBe(false);
    expect(JSON.parse(await t.execute({ delay_minutes: 5 })).ok).toBe(false);
    expect(JSON.parse(await t.execute({ message: "x" })).error).toContain("缺少时间");
    expect(JSON.parse(await scheduleTool(book, undefined).execute({ message: "x", delay_minutes: 5 })).ok).toBe(false);
  });

  it("支持带时区的绝对时间；list / cancel 只管自己对话里的", async () => {
    const book = new ScheduleBook(() => {});
    const at = new Date(Date.now() + 3 * 3600_000).toISOString();
    const mine = scheduleTool(book, "s1");
    const other = scheduleTool(book, "s2");
    const r = JSON.parse(await mine.execute({ title: "t", message: "m", at }));
    expect(r.ok).toBe(true);
    expect(JSON.parse(await mine.execute({ action: "list" })).schedules).toHaveLength(1);
    expect(JSON.parse(await other.execute({ action: "list" })).schedules).toHaveLength(0);
    expect(JSON.parse(await other.execute({ action: "cancel", id: r.id })).ok).toBe(false);
    expect(JSON.parse(await mine.execute({ action: "cancel", id: r.id })).ok).toBe(true);
    expect(book.list("s1")).toHaveLength(0);
  });

  it("每个对话最多 20 条", async () => {
    const book = new ScheduleBook(() => {});
    const t = scheduleTool(book, "s1");
    for (let i = 0; i < MAX_PER_SESSION; i++) expect(JSON.parse(await t.execute({ message: "m", delay_minutes: 5 + i })).ok).toBe(true);
    expect(JSON.parse(await t.execute({ message: "m", delay_minutes: 99 })).error).toContain("已经有");
  });
});

describe("wait", () => {
  it("睡够时间后返回；点停止立刻醒", async () => {
    const ac = new AbortController();
    const w = waitTool(ac.signal);
    const p = w.execute({ seconds: 30, reason: "等服务起来" });
    vi.advanceTimersByTime(30_000);
    const done = JSON.parse(await p);
    expect(done).toMatchObject({ ok: true, waited_sec: 30 });
    expect(done.interrupted).toBeUndefined();
    const p2 = w.execute({ seconds: 600 });
    ac.abort();
    expect(JSON.parse(await p2).interrupted).toBe(true);
  });
});

describe("命令与对外动作的规矩", () => {
  it("新会话的系统要求里带上", () => {
    const p = agentSafetyPrompt("E:/repo", true);
    expect(p).toContain(AGENT_GUARDS);
    expect(p).toContain("--fix");
    expect(p).toContain("永远不要自动合并 MR");
  });
});
