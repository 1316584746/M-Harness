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

  it("触发收紧：只有点「推进」或本轮明说提测才算授权；停留在节点/普通对话绝不自动提测", () => {
    expect(ship).toContain("只有两种情况算提测授权");
    expect(ship).toContain("用户在这一轮消息里明说要提测");
    expect(ship).toContain("都不算授权");
    expect(ship).toContain("不提交、不推送、不合流、不建 MR、不发提测通知");
    expect(ship).toContain("**没说提测就不建提测 MR**");
    // 旧口径（停留在此步的任意一轮都当已授权）不得回来
    expect(ship).not.toContain("提测由用户点「推进」触发，视为已授权：**默认不提问，直接提交、推送、合流、建 MR、群里 @ 测试。**");
  });

  it("重复提测：复用分支更新，原 MR opened 就跟上更新、merged/closed 就推送后建新 MR；产物记录复用分支", () => {
    expect(ship).toContain("按第 4 步第 0 条复用它的合流分支往后更新");
    expect(ship).toContain("复用的合流分支：<分支名（上次 MR 状态 opened / merged / closed / 未知）>");
  });
});
