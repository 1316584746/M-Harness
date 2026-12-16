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
});
