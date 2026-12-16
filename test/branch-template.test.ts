import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterAll, describe, expect, it } from "vitest";
import { branchNameFromTemplate, branchNamePattern, branchTemplateIssues, DEFAULT_BRANCH_TEMPLATE } from "../src/tools/branch-template";
import { branchInfo, ensureOnBranch, fetchRepo, startFeatureBranch } from "../src/tools/git";
import { ensureWorktree } from "../src/tools/worktree";

const DAY = new Date(2026, 11, 16, 10, 30, 0);
const roots: string[] = [];
const git = (cwd: string, ...a: string[]) => {
  const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};
function repo(base: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mh-bt-"));
  roots.push(dir);
  git(dir, "init", "-q", "-b", base);
  fs.writeFileSync(path.join(dir, "a.txt"), "1\n");
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "init");
  return dir;
}
afterAll(() => {
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true });
});

describe("分支命名模板（参照 Flowship：feature/{storyId}-{taskTitle}）", () => {
  it("默认模板：storyId + 任务名，多仓同一个名字；没有 storyId 也不出现多余横线", () => {
    expect(DEFAULT_BRANCH_TEMPLATE).toBe("feature/{storyId}-{taskTitle}");
    expect(branchNameFromTemplate(undefined, { storyId: "7202496818", taskTitle: "课时班型扣减专项", now: DAY })).toBe("feature/7202496818-课时班型扣减专项");
    expect(branchNameFromTemplate("", { taskTitle: "导出报表" })).toBe("feature/导出报表");
  });

  it("支持 {date:格式} / {username}；非法字符逐段清洗", () => {
    expect(branchNameFromTemplate("feature/{date:yyyyMMdd}-{taskTitle}", { taskTitle: "导出报表", now: DAY })).toBe("feature/20261216-导出报表");
    expect(branchNameFromTemplate("feature/{username}/{storyId}-{taskTitle}", { username: "kevin", storyId: "7202496818", taskTitle: "需求" })).toBe("feature/kevin/7202496818-需求");
    expect(branchNameFromTemplate(undefined, { storyId: "7202496818", taskTitle: "【课时】班型 扣减/A？", now: DAY })).toBe("feature/7202496818-课时-班型-扣减-A");
  });

  it("生成的名字不合法就兜底 feature/<storyId|task>-<时间>", () => {
    expect(branchNameFromTemplate("{storyId}", { storyId: "", now: DAY })).toBe("feature/task-20261216-103000");
  });

  it("模板校验：不认识的占位符 / 日期里还剩字母会被指出", () => {
    expect(branchTemplateIssues(DEFAULT_BRANCH_TEMPLATE)).toEqual([]);
    expect(branchTemplateIssues("feature/{date:yyyyMMdd}-{taskTitle}")).toEqual([]);
    expect(branchTemplateIssues("feature/{foo}-{taskTitle}")).toEqual(["{foo}"]);
    expect(branchTemplateIssues("feature/{date:abc}")).toEqual(["{date:abc}"]);
  });

  it("旧分支匹配（复用）：storyId 固定、日期 / 用户名当通配", () => {
    const p = branchNamePattern("feature/{storyId}-{date:yyyyMMdd}", { storyId: "7202496818" });
    expect(p.test("feature/7202496818-20261210")).toBe(true);
    expect(p.test("feature/7202496818-20261216")).toBe(true);
    expect(p.test("feature/9999999999-20261216")).toBe(false);
  });
});

describe("建分支 / 建独立工作区按模板命名", () => {
  it("startFeatureBranch 给 storyId 时用默认模板（feature/<storyId>-<任务名>）", async () => {
    const dir = repo("release");
    const r = await startFeatureBranch(dir, "release", "课时班型扣减专项", { storyId: "7202496818", now: DAY });
    expect(r).toMatchObject({ ok: true, branch: "feature/7202496818-课时班型扣减专项", created: true });
    // 再跑一次：同一分支复用，不会新建第二个
    const again = await startFeatureBranch(dir, "release", "课时班型扣减专项", { storyId: "7202496818", now: DAY });
    expect(again).toMatchObject({ ok: true, reused: true, branch: "feature/7202496818-课时班型扣减专项" });
  });

  it("ensureWorktree：工作区分支也叫 feature/<storyId>-<任务名>；模板里带日期时，旧日期建过的同名系列会复用", async () => {
    const dir = repo("release");
    const taskDir = path.join(path.dirname(dir), path.basename(dir) + "-wt");
    roots.push(taskDir);
    const r = await ensureWorktree(dir, taskDir, "release", "课时班型扣减专项", { storyId: "7202496818", now: DAY });
    expect(r).toMatchObject({ ok: true, branch: "feature/7202496818-课时班型扣减专项" });
    const work = path.join(path.dirname(dir), path.basename(dir) + "-wt2");
    roots.push(work);
    const r2 = await ensureWorktree(dir, work, "release", "导出报表", { storyId: "7202496819", template: "feature/{storyId}-{date:yyyyMMdd}", now: DAY });
    expect(r2).toMatchObject({ ok: true, branch: "feature/7202496819-20261216" });
  });

  it("ensureOnBranch：工作区被切到别的分支就自动切回任务分支；找不到分支时报错", async () => {
    const dir = repo("release");
    git(dir, "checkout", "-q", "-b", "feature/7202496818-课时班型扣减专项");
    git(dir, "switch", "-q", "release");
    expect(await ensureOnBranch(dir, "feature/7202496818-课时班型扣减专项")).toMatchObject({ ok: true, switched: true, current: "feature/7202496818-课时班型扣减专项" });
    expect(git(dir, "branch", "--show-current")).toBe("feature/7202496818-课时班型扣减专项");
    // 已经在目标分支上：不切，直接 ok
    expect(await ensureOnBranch(dir, "feature/7202496818-课时班型扣减专项")).toMatchObject({ ok: true, current: "feature/7202496818-课时班型扣减专项" });
    expect(await ensureOnBranch(dir, "feature/不存在的分支")).toMatchObject({ ok: false });
  });

  it("branchInfo.checkedOut：别的工作区（含原仓）检出的分支标出来（列表里置灰、不能重复检出）；fetchRepo 没远端时报错", async () => {
    const dir = repo("release");
    const wt = path.join(path.dirname(dir), path.basename(dir) + "-wtb");
    roots.push(wt);
    git(dir, "worktree", "add", "-q", "-b", "feature/x", wt);
    const inWt = await branchInfo(wt);
    expect(inWt.current).toBe("feature/x");
    expect(path.resolve(inWt.checkedOut?.release ?? "")).toBe(path.resolve(dir)); // 原仓正检着 release → 工作区里不能再切到 release
    expect(inWt.checkedOut?.["feature/x"]).toBeUndefined();
    const inMain = await branchInfo(dir);
    expect(path.resolve(inMain.checkedOut?.["feature/x"] ?? "")).toBe(path.resolve(wt));
    expect((await fetchRepo(dir)).ok).toBe(false);
  });
});
