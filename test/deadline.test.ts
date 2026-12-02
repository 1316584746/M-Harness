import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PausableDeadline } from "../src/core/deadline";

describe("PausableDeadline", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("没人暂停时到点超时，原因是 TimeoutError", () => {
    const d = new PausableDeadline(1000);
    vi.advanceTimersByTime(999);
    expect(d.signal.aborted).toBe(false);
    vi.advanceTimersByTime(2);
    expect(d.signal.aborted).toBe(true);
    expect((d.signal.reason as Error).name).toBe("TimeoutError");
  });

  it("等人的时候时钟暂停：等再久也不算，恢复后接着走剩下的时间", () => {
    const d = new PausableDeadline(1000);
    vi.advanceTimersByTime(600);
    const resume = d.pause();
    vi.advanceTimersByTime(30 * 60_000);
    expect(d.signal.aborted).toBe(false);
    resume();
    vi.advanceTimersByTime(399);
    expect(d.signal.aborted).toBe(false);
    vi.advanceTimersByTime(2);
    expect(d.signal.aborted).toBe(true);
  });

  it("同时有多处在等：全部恢复后才继续计时；重复恢复无副作用", () => {
    const d = new PausableDeadline(1000);
    const r1 = d.pause();
    const r2 = d.pause();
    r1();
    r1();
    vi.advanceTimersByTime(5000);
    expect(d.signal.aborted).toBe(false);
    r2();
    vi.advanceTimersByTime(1001);
    expect(d.signal.aborted).toBe(true);
  });

  it("累计暂停有上限：超过后时钟照常走，免得没人看到提问时任务永远卡着", () => {
    const d = new PausableDeadline(1000, 10_000);
    d.pause();
    vi.advanceTimersByTime(10_000);
    expect(d.signal.aborted).toBe(false);
    vi.advanceTimersByTime(1001);
    expect(d.signal.aborted).toBe(true);
  });

  it("wrap：函数执行期间暂停，抛错也会恢复", async () => {
    const d = new PausableDeadline(1000);
    let release!: () => void;
    const slow = d.wrap(() => new Promise<string>(r => (release = () => r("ok"))));
    const p = slow();
    vi.advanceTimersByTime(60_000);
    expect(d.signal.aborted).toBe(false);
    release();
    await expect(p).resolves.toBe("ok");
    const bad = d.wrap(async () => {
      throw new Error("x");
    });
    await expect(bad()).rejects.toThrow("x");
    vi.advanceTimersByTime(1001);
    expect(d.signal.aborted).toBe(true);
  });

  it("dispose 之后不再触发", () => {
    const d = new PausableDeadline(1000);
    d.dispose();
    vi.advanceTimersByTime(5000);
    expect(d.signal.aborted).toBe(false);
  });
});
