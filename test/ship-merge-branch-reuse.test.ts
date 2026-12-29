import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ship = fs.readFileSync(path.resolve(process.cwd(), "desktop/renderer/src/prompts/action-ship.md"), "utf8");

describe("提测（ship）：合流分支复用制——存在就复用往后更新，不再每次新建", () => {
  it("铁律：合流分支复用不新建，只许向前合并推进、不强推不覆盖", () => {
    expect(ship).toContain("**合流分支复用，不新建**");
    expect(ship).toContain("已存在（本地或远端）就复用它往后更新");
    expect(ship).toContain("先合最新测试分支、再合 feature，正常推送，不强推、不重置、不覆盖远端");
    expect(ship).toContain("不再因为重提测就新开 `-2`、`-3`");
  });

  it("合流步骤：每次提测先定位可复用的旧合流分支，按原名优先 / 编号最大选一个复用", () => {
    expect(ship).toContain("先定位可复用的旧合流分支（每次提测都查，存在就复用，不新建）");
    expect(ship).toContain("无后缀的原名优先，原名不存在时选编号最大的");
    expect(ship).toContain("不要新建 `-2`、`-3`");
    expect(ship).toContain("state=all&source_branch=");
    expect(ship).toContain("被拒（远端被别人改过）就停下这个仓报告，**绝不强推**");
    // 复用制下不再删分支腾名
    expect(ship).not.toContain("push origin --delete <合流分支>");
  });

  it("重复提测：复用分支更新，原 MR opened 就跟上更新、merged/closed 就推送后建新 MR；产物记录复用分支", () => {
    expect(ship).toContain("按第 4 步第 0 条复用它的合流分支往后更新");
    expect(ship).toContain("复用的合流分支：<分支名（上次 MR 状态 opened / merged / closed / 未知）>");
  });
});
