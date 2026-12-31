import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { TraceStore } from "../desktop/main/traces";

// TraceStore 从 backend.ts 拆出（M6 渐进拆分第一块）：列表摘要与路径守卫口径不变，用真实临时目录锁定
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mh-traces-"));
const line = (event: unknown) => JSON.stringify({ ts: 1, event });
fs.writeFileSync(
  path.join(dir, "20261231-120000-ab.jsonl"),
  [line({ type: "run_start", input: "你好", provider: "p1" }), line({ type: "done", reason: "final" })].join("\n") + "\n",
);
fs.writeFileSync(path.join(dir, "notes.txt"), "not a trace");

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("TraceStore（拆自 backend 的运行记录列表/读取）", () => {
  const store = new TraceStore(() => dir);

  it("列表只含 jsonl 并拼出输入/提供方/结束原因摘要", () => {
    const list = store.list();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ name: "20261231-120000-ab", input: "你好", provider: "p1", reason: "final" });
  });

  it("读取目录内 jsonl 返回行；目录外与非 jsonl 路径被拒", () => {
    const rows = store.read(path.join(dir, "20261231-120000-ab.jsonl"));
    expect(rows).toHaveLength(2);
    expect(() => store.read(path.join(dir, "notes.txt"))).toThrow("非法的 trace 路径");
    expect(() => store.read(path.join(os.tmpdir(), "outside.jsonl"))).toThrow("非法的 trace 路径");
  });

  it("目录不存在时列表为空（不抛）", () => {
    expect(new TraceStore(() => path.join(dir, "missing")).list()).toEqual([]);
  });
});
