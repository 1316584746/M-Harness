import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ship = fs.readFileSync(path.resolve(process.cwd(), "desktop/renderer/src/prompts/action-ship.md"), "utf8");

describe("提测（ship）：临时合并分支的 MR 合并后要删源分支", () => {
  it("铁律写明：旧 MR 已 merged → 删它的源分支（临时合流分支），只删合流分支", () => {
    expect(ship).toContain("旧 MR 已经合并的，删掉它的源分支（合流分支）");
    expect(ship).toContain("只删合流分支，绝不删 feature / 测试分支 / 联调分支");
    expect(ship).toContain("MR 还是 opened 的不要删");
  });

  it("合流步骤：先查旧合流分支的 MR 状态，确认 merged 才删（远端 + 本地），不会误删", () => {
    expect(ship).toContain("先清理已经合并的旧合流分支（每次提测都查）");
    expect(ship).toContain("state=merged&source_branch=");
    expect(ship).toContain("只在能确认 `merged` 时才删");
    expect(ship).toContain("push origin --delete <合流分支>");
    expect(ship).toContain("branch -D <合流分支>");
    expect(ship).toContain("ls-remote --heads origin <合流分支>");
    expect(ship).toContain("绝不删 feature、绝不删测试分支 / 联调分支");
  });

  it("重复提测与产物：先清理已 merged 的旧合流分支，opened 的保留并提醒关旧 MR；产物记录删除结果", () => {
    expect(ship).toContain("先按第 4 步第 0 条把已经 `merged` 的旧合流分支删掉（源分支）");
    expect(ship).toContain("已删除的旧合流分支（旧 MR 已 merged）");
  });
});
