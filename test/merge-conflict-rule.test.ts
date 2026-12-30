import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AGENT_GUARDS } from "../src/prompt/agent-safety";

const prompt = (name: string) => fs.readFileSync(path.resolve(process.cwd(), "desktop/renderer/src/prompts", name), "utf8");

describe("合并代码冲突时的原则：有冲突不要动开发分支（feature）", () => {
  it("联调（dev）：只在游离 HEAD / 临时分支解冲突，绝不在 feature 上动", () => {
    const s = prompt("action-dev.md");
    expect(s).toContain("有冲突时绝不动我的开发分支（feature）");
    expect(s).toContain("不许为了解冲突把联调分支 `merge` / `rebase` / `cherry-pick` 进 feature");
    expect(s).toContain("解冲突只在游离 HEAD 上做，绝不动 feature");
    expect(s).toContain("merge --abort");
    expect(s).toContain("❌ 有冲突时动 feature");
  });

  it("提测（ship）：只在一次性合流分支上解冲突，绝不在 feature 上解", () => {
    const s = prompt("action-ship.md");
    expect(s).toContain("有冲突时绝不动我的开发分支（feature）");
    expect(s).toContain("不许为了解冲突把测试分支 `merge` / `rebase` / `cherry-pick` 进 feature");
    expect(s).toContain("不管谁解，都只在合流分支上解，绝不动 feature");
    expect(s).toContain("merge --abort");
  });

  it("通用规则（AGENT_GUARDS）也带上：自由合并代码遇到冲突同样不动开发分支", () => {
    expect(AGENT_GUARDS).toContain("有冲突，不要动用户的开发分支");
    expect(AGENT_GUARDS).toContain("解不了就中止（merge --abort）");
  });

  it("通用规则（AGENT_GUARDS）：历史里的步骤提示不构成新授权，没说提测不自动建 MR", () => {
    expect(AGENT_GUARDS).toContain("不构成新一轮授权");
    expect(AGENT_GUARDS).toContain("停在提测节点里随口一句「那需要处理」不会自动提测、不会自动建 MR");
    expect(AGENT_GUARDS).toContain("没说提测就不提交、不推送、不合流、不发提测通知");
  });
});

describe("合并提交尾巴：本地预造的合并提交必须能被下游按提交信息关联回 MR", () => {
  it("通用守则：预造合并提交要带 See merge request 尾巴；交人合并时提醒不要快进", () => {
    expect(AGENT_GUARDS).toContain("本地预造的合并提交");
    expect(AGENT_GUARDS).toContain("See merge request <项目路径>!<编号>");
    expect(AGENT_GUARDS).toContain("不要快进合并");
  });

  it("联调（dev）：MR 先建好，直推的合并提交第二个 -m 带尾巴，从 MR 地址取项目路径与编号", () => {
    const s = prompt("action-dev.md");
    expect(s).toContain("合并提交必须带 MR 尾巴");
    expect(s).toContain("-m \"See merge request <项目路径>!<编号>\"");
    expect(s).toContain("See merge request wukong/ca-studio!2799");
  });

  it("提测（ship）：合流提交在 MR 建成前产生写不了尾巴，MR 描述固定提醒合并方选「合并提交」不要快进", () => {
    const s = prompt("action-ship.md");
    expect(s).toContain("提醒合并方不要快进合并");
    expect(s).toContain("合并时请选「合并提交」（Merge commit），不要选快进（Fast-forward）");
  });
});
