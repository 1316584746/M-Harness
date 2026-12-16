import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { pruneTraces, readTraceEnds } from "../src/core/trace";

const line = (event: any) => JSON.stringify({ ts: 1, runId: "r", event });
const mk = (dir: string, name: string, lines: string[], mtime?: number) => {
  const p = path.join(dir, name);
  fs.writeFileSync(p, lines.join("\n") + "\n", "utf8");
  if (mtime) fs.utimesSync(p, new Date(mtime), new Date(mtime));
  return p;
};

describe("trace 列表只读首尾行（不整份读几 MB 的 trace）", () => {
  it("首尾行取到 run_start / done", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trace-ends-"));
    const p = mk(dir, "a.jsonl", [
      line({ type: "run_start", runId: "r", provider: "cursor", input: "你好" }),
      line({ type: "model_call", step: 1, messages: [] }),
      line({ type: "done", reason: "final", text: "完成了" }),
    ]);
    const { first, last } = readTraceEnds(p);
    expect(first?.event).toMatchObject({ type: "run_start", provider: "cursor", input: "你好" });
    expect(last?.event).toMatchObject({ type: "done", reason: "final" });
  });

  it("首行 / 末行比读取窗口还长时回退读全行", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trace-ends-"));
    const longText = "很长的输出".repeat(80_000);
    const p = mk(dir, "big.jsonl", [
      line({ type: "run_start", runId: "r", provider: "p", input: longText.slice(0, 300_000) }),
      line({ type: "done", reason: "final", text: longText }),
    ]);
    const { first, last } = readTraceEnds(p);
    expect(first?.event).toMatchObject({ type: "run_start", provider: "p" });
    expect((first?.event as any).input.length).toBe(300_000);
    expect(last?.event).toMatchObject({ type: "done", reason: "final" });
  });

  it("空 / 损坏 / 不存在的文件不抛，返回空对象", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trace-ends-"));
    const empty = path.join(dir, "empty.jsonl");
    fs.writeFileSync(empty, "");
    expect(readTraceEnds(empty)).toEqual({});
    const bad = path.join(dir, "bad.jsonl");
    fs.writeFileSync(bad, "not json\n");
    expect(readTraceEnds(bad)).toEqual({});
    expect(readTraceEnds(path.join(dir, "missing.jsonl"))).toEqual({});
  });
});

describe("旧 trace 清理", () => {
  it("超过 keepDays 天且不在最近 keepCount 个里的才删，非 jsonl 不动", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trace-prune-"));
    const now = Date.now();
    const day = 86_400_000;
    mk(dir, "new1.jsonl", [line({ type: "done", reason: "final" })], now - 1 * day);
    mk(dir, "new2.jsonl", [line({ type: "done", reason: "final" })], now - 2 * day);
    mk(dir, "recent-old.jsonl", [line({ type: "done", reason: "final" })], now - 20 * day);
    mk(dir, "old1.jsonl", [line({ type: "done", reason: "final" })], now - 40 * day);
    mk(dir, "old2.jsonl", [line({ type: "done", reason: "final" })], now - 50 * day);
    fs.writeFileSync(path.join(dir, "note.txt"), "别删我");
    const n = pruneTraces(dir, { keepDays: 30, keepCount: 2, now });
    expect(n).toBe(2);
    const left = fs.readdirSync(dir).sort();
    expect(left).toContain("new1.jsonl");
    expect(left).toContain("new2.jsonl");
    expect(left).toContain("recent-old.jsonl"); // 只有 20 天，即使不在最近 2 个里也不删
    expect(left).toContain("note.txt");
    expect(left).not.toContain("old1.jsonl");
    expect(left).not.toContain("old2.jsonl");
  });

  it("目录不存在返回 0", () => {
    expect(pruneTraces(path.join(os.tmpdir(), "no-such-trace-dir-" + Date.now()))).toBe(0);
  });
});
