import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config";
import { defaultWorkspaceMode, inRepoNote, isInRepo, isolatedDriftNote, toggleWorkspaceMode } from "../desktop/renderer/src/lib/workspaceMode";

describe("任务运行方式（隔离工作区 / 原仓共用）：参照 Flowship 的「新任务默认使用 worktree」开关", () => {
  it("默认隔离（isolated）；只有显式 in-repo 或设置 isolateWorktreeDefault=false 才是原仓", () => {
    expect(defaultWorkspaceMode(undefined)).toBe("isolated");
    expect(defaultWorkspaceMode({})).toBe("isolated");
    expect(defaultWorkspaceMode({ isolateWorktreeDefault: true })).toBe("isolated");
    expect(defaultWorkspaceMode({ isolateWorktreeDefault: false })).toBe("in-repo");
    expect(isInRepo({ workspaceMode: "in-repo" })).toBe(true);
    expect(isInRepo({ workspaceMode: "isolated" })).toBe(false);
    expect(isInRepo({})).toBe(false);
  });

  it("手动切换（任务页）：原仓共用 → 隔离；隔离 / 未定 → 原仓共用（全局开关不回溯已有任务，靠这个任务级切换）", () => {
    expect(toggleWorkspaceMode({ workspaceMode: "in-repo" })).toBe("isolated");
    expect(toggleWorkspaceMode({ workspaceMode: "isolated" })).toBe("in-repo");
    expect(toggleWorkspaceMode({})).toBe("in-repo");
  });

  it("配置能写 isolateWorktreeDefault（不写 = 默认开）", () => {
    expect(parseConfig({}).isolateWorktreeDefault).toBeUndefined();
    expect(parseConfig({ isolateWorktreeDefault: false }).isolateWorktreeDefault).toBe(false);
    expect(parseConfig({ isolateWorktreeDefault: true }).isolateWorktreeDefault).toBe(true);
  });

  it("原仓模式附注：列出仓库 / 目录 / 当前分支 / 未提交改动，交代「不建分支、git 副作用先问、不自己切分支」", () => {
    const s = inRepoNote([
      { name: "ca-studio", dir: "E:/IDEA/ca-studio", branch: "feature/x", dirty: true },
      { name: "wk-crm", dir: "E:/IDEA/wk-crm", branch: "release/1.30.1" },
    ]);
    expect(s).toContain("【原仓运行】");
    expect(s).toContain("ca-studio（E:/IDEA/ca-studio）：当前分支 feature/x，有未提交改动");
    expect(s).toContain("wk-crm（E:/IDEA/wk-crm）：当前分支 release/1.30.1");
    expect(s).toContain("不建隔离工作区、不新建任务分支");
    expect(s).toContain("commit / push / 新建或切换分支 / stash / reset");
    expect(s).toContain("先让用户确认");
    expect(s).toContain("不要自行切分支");
    expect(inRepoNote([])).toBe("");
  });

  it("隔离模式的分支漂移提醒：给命令、说清楚切不回去不要 stash/reset/force 而是 ask_user；纯提问不用切", () => {
    const s = isolatedDriftNote(["ca-studio（D:/wt/t1/ca-studio）任务分支是 feature/7202496818-课时，当前在 release/25（没自动切回）"]);
    expect(s).toContain("【分支提醒】");
    expect(s).toContain("feature/7202496818-课时");
    expect(s).toContain("git -C <工作区目录> switch <任务分支>");
    expect(s).toContain("branch --show-current");
    expect(s).toContain("不要 stash / reset / force");
    expect(s).toContain("ask_user");
    expect(s).toContain("只是提问");
    expect(isolatedDriftNote([])).toBe("");
  });
});
