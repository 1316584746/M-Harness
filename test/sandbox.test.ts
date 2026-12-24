import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isInside, resolveInside, resolveInsideAny } from "../src/tools/sandbox";

describe("resolveInsideAny 多根沙箱", () => {
  let base: string;
  let repoA: string;
  let repoB: string;
  beforeAll(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), "mh-sandbox-"));
    repoA = path.join(base, "task", "ca-studio");
    repoB = path.join(base, "task", "wk-crm");
    fs.mkdirSync(path.join(repoA, "src"), { recursive: true });
    fs.mkdirSync(path.join(repoB, "src"), { recursive: true });
    fs.writeFileSync(path.join(repoB, "src", "X.java"), "class X {}");
  });
  afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

  it("相对路径以主根为基", () => {
    expect(resolveInsideAny([repoA, repoB], "src/X.java")).toBe(path.join(repoA, "src", "X.java"));
  });
  it("绝对路径落在第二个根内放行（多仓第二个仓可写）", () => {
    const abs = path.join(repoB, "src", "X.java");
    expect(resolveInsideAny([repoA, repoB], abs)).toBe(abs);
  });
  it("../ 逃到兄弟根放行，逃到根之外拒绝", () => {
    expect(resolveInsideAny([repoA, repoB], "../wk-crm/src/X.java")).toBe(path.join(repoB, "src", "X.java"));
    expect(() => resolveInsideAny([repoA, repoB], "../../outside.txt")).toThrow(/路径越界/);
    expect(() => resolveInsideAny([repoA, repoB], path.join(base, "outside.txt"))).toThrow(/路径越界/);
  });
  it("单根行为不变：根外拒绝、根内放行", () => {
    const abs = path.join(repoB, "src", "X.java");
    expect(() => resolveInside(repoA, abs)).toThrow(/路径越界/);
    expect(resolveInside(repoA, "src")).toBe(path.join(repoA, "src"));
  });
  it("尚不存在的新文件路径在第二根内也放行（写入场景）", () => {
    const abs = path.join(repoB, "src", "New.java");
    expect(resolveInsideAny([repoA, repoB], abs)).toBe(abs);
  });
  it("isInside 大小写与嵌套判定", () => {
    expect(isInside(repoA, path.join(repoA, "a", "b"))).toBe(true);
    expect(isInside(repoA, repoB)).toBe(false);
    expect(isInside(repoA, path.join(repoA, "..", "wk-crm"))).toBe(false);
  });
});
