import { describe, expect, it } from "vitest";
import { batchOptions, batchSummary, runBatch } from "../desktop/renderer/src/lib/defectBatch";
import type { DefectTransitions } from "../desktop/shared/defects";

const tr = (...items: Array<[string, string, boolean?]>): DefectTransitions => ({ ok: true, items: items.map(([id, name, needsForm]) => ({ id, name, ...(needsForm ? { needsForm } : {}) })) });

describe("批量流转：按目标状态合并选项", () => {
  it("同一个目标状态合并，各缺陷用各自的流转 id；覆盖多的排前面", () => {
    const { options, failed } = batchOptions(["a", "b", "c"], {
      a: tr(["11", "处理中"], ["12", "已解决"]),
      b: tr(["21", "已解决"], ["22", "关闭"]),
      c: tr(["31", "已解决"]),
    });
    expect(failed).toEqual([]);
    expect(options.map(o => o.name)).toEqual(["已解决", "处理中", "关闭"]);
    expect(options[0].ids).toEqual({ a: "12", b: "21", c: "31" });
    expect(options[1].ids).toEqual({ a: "11" });
  });

  it("需要填表单的流转不算；取不到可流转状态的缺陷记入 failed 跳过", () => {
    const { options, failed } = batchOptions(["a", "b", "c"], { a: tr(["1", "已解决", true], ["2", "关闭"]), b: { ok: false, items: [], error: "超时" }, c: undefined });
    expect(options).toEqual([{ name: "关闭", ids: { a: "2" } }]);
    expect(failed).toEqual(["b", "c"]);
  });

  it("没有共同可去的状态：选项为空", () => {
    expect(batchOptions(["a"], { a: tr(["1", "x", true]) }).options).toEqual([]);
  });
});

describe("批量流转：一个一个做", () => {
  const opt = { name: "已解决", ids: { a: "1", b: "2", c: "3" } };

  it("全部成功：按顺序调用，进度逐个上报", async () => {
    const calls: string[] = [];
    const prog: string[] = [];
    const r = await runBatch(opt, async (k, id) => (calls.push(`${k}:${id}`), { ok: true }), (d, t) => prog.push(`${d}/${t}`));
    expect(calls).toEqual(["a:1", "b:2", "c:3"]);
    expect(prog).toEqual(["1/3", "2/3", "3/3"]);
    expect(r).toEqual({ ok: ["a", "b", "c"], failed: [] });
  });

  it("某一个失败（返回失败或抛错）不影响后面的", async () => {
    const r = await runBatch(opt, async k => {
      if (k === "a") return { ok: false, error: "无权流转" };
      if (k === "b") throw new Error("网络断了");
      return { ok: true };
    });
    expect(r.ok).toEqual(["c"]);
    expect(r.failed).toEqual([{ key: "a", error: "无权流转" }, { key: "b", error: "网络断了" }]);
  });

  it("结果一句话：成功数、跳过数；有失败时列出标题和原因（最多 3 个）", () => {
    const title = (k: string) => `缺陷-${k}`;
    expect(batchSummary("已解决", { ok: ["a", "b"], failed: [] }, title)).toEqual({ ok: true, text: "已把 2 个流转到「已解决」" });
    expect(batchSummary("已解决", { ok: ["a"], failed: [] }, title, 2).text).toBe("已把 1 个流转到「已解决」；2 个当前状态不能流转到它，已跳过");
    const bad = batchSummary("已解决", { ok: ["a"], failed: ["b", "c", "d", "e"].map(key => ({ key, error: "无权流转" })) }, title);
    expect(bad.ok).toBe(false);
    expect(bad.text).toContain("4 个失败");
    expect(bad.text).toContain("「缺陷-b」无权流转");
    expect(bad.text).not.toContain("缺陷-e");
    expect(bad.text).toContain("…");
  });
});
