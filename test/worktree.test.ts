import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { ensureWorktree, removeWorktree } from "../src/tools/worktree";
import { isolationNote, taskDirs } from "../desktop/renderer/src/lib/taskDirs";

const roots: string[] = [];
const git = (cwd: string, ...a: string[]) => {
  const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "protocol.file.allow=always", ...a], { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};
const commit = (dir: string, file: string, text: string) => {
  fs.writeFileSync(path.join(dir, file), text);
  git(dir, "add", ".");
  git(dir, "commit", "-m", `edit ${file}`);
};
const DAY = new Date(2026, 10, 23, 13, 0, 0);

describe("ensureWorktree：每个任务一个独立工作区", () => {
  let root: string;
  let origin: string;
  let work: string;
  let other: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "wt-"));
    roots.push(root);
    origin = path.join(root, "origin.git");
    git(root, "init", "--bare", "-b", "release", origin);
    other = path.join(root, "other");
    git(root, "clone", origin, other);
    commit(other, "a.txt", "1\n");
    git(other, "push", "origin", "HEAD:release");
    work = path.join(root, "work");
    git(root, "clone", origin, work);
  });
  afterAll(() => {
    for (const r of roots) fs.rmSync(r, { recursive: true, force: true });
  });
  const dirOf = (id: string) => path.join(root, "worktrees", id, "repo");

  it("老任务迁移（adopt）：开发分支正被仓库目录检出 → 分支和没提交的改动（含新文件）搬进工作区，仓库目录退回基线", async () => {
    git(work, "switch", "-c", "feature-导出报表-20261120");
    commit(work, "done.txt", "已提交\n");
    fs.writeFileSync(path.join(work, "a.txt"), "改过的\n");
    fs.writeFileSync(path.join(work, "new.txt"), "新文件\n");

    const r = await ensureWorktree(work, dirOf("t1"), "release", "导出报表", { now: DAY, adopt: true });
    expect(r).toMatchObject({ ok: true, branch: "feature-导出报表-20261120", reused: true });
    expect(r.skipped).toBeUndefined();
    const wt = dirOf("t1");
    expect(git(wt, "branch", "--show-current")).toBe("feature-导出报表-20261120");
    expect(fs.readFileSync(path.join(wt, "done.txt"), "utf8").replace(/\r/g, "")).toBe("已提交\n");
    expect(fs.readFileSync(path.join(wt, "a.txt"), "utf8").replace(/\r/g, "")).toBe("改过的\n");
    expect(fs.readFileSync(path.join(wt, "new.txt"), "utf8").replace(/\r/g, "")).toBe("新文件\n");
    // 仓库目录：回到基线分支、干干净净、没有残留 stash
    expect(git(work, "branch", "--show-current")).toBe("release");
    expect(git(work, "status", "--porcelain")).toBe("");
    expect(git(work, "stash", "list")).toBe("");
  });

  it("老任务迁移：分支没人检出 → 直接在工作区检出它；找不到任务的分支 → 照常新建", async () => {
    git(work, "switch", "-c", "feature-导出报表-20261120");
    commit(work, "done.txt", "已提交\n");
    git(work, "switch", "release");
    const r = await ensureWorktree(work, dirOf("t1"), "release", "导出报表", { now: DAY, adopt: true });
    expect(r).toMatchObject({ ok: true, branch: "feature-导出报表-20261120", reused: true });
    expect(fs.existsSync(path.join(dirOf("t1"), "done.txt"))).toBe(true);

    const f = await ensureWorktree(work, dirOf("t2"), "release", "别的需求", { now: DAY, adopt: true });
    expect(f).toMatchObject({ ok: true, branch: "feature-别的需求-20261123", created: true });
  });

  it("老任务迁移：别的需求的分支不会被误搬", async () => {
    git(work, "switch", "-c", "feature-别的需求-20261120");
    fs.writeFileSync(path.join(work, "wip.txt"), "别人的改动");
    const r = await ensureWorktree(work, dirOf("t1"), "release", "导出报表", { now: DAY, adopt: true });
    expect(r.branch).toBe("feature-导出报表-20261123");
    expect(git(work, "branch", "--show-current")).toBe("feature-别的需求-20261120");
    expect(fs.existsSync(path.join(work, "wip.txt"))).toBe(true);
  });
  it("基于远端最新的基线分支新建 feature 分支 + 目录；仓库原来的目录一点不动", async () => {
    commit(other, "b.txt", "new\n");
    git(other, "push", "origin", "HEAD:release");
    fs.writeFileSync(path.join(work, "wip.txt"), "我在 IDEA 里的未提交改动");
    const before = git(work, "branch", "--show-current");

    const r = await ensureWorktree(work, dirOf("t1"), "release", "导出报表", { now: DAY });
    expect(r).toMatchObject({ ok: true, branch: "feature-导出报表-20261123", base: "release", created: true });
    expect(git(dirOf("t1"), "branch", "--show-current")).toBe("feature-导出报表-20261123");
    expect(fs.existsSync(path.join(dirOf("t1"), "b.txt"))).toBe(true); // 取到了远端最新
    expect(fs.existsSync(path.join(dirOf("t1"), "wip.txt"))).toBe(false); // 原目录的未提交改动没带过来
    // 原目录：分支没变、改动还在、没有 stash
    expect(git(work, "branch", "--show-current")).toBe(before);
    expect(fs.existsSync(path.join(work, "wip.txt"))).toBe(true);
    expect(git(work, "stash", "list")).toBe("");
  });

  it("在原目录里切分支，不影响任务的工作区；任务里改东西也不影响原目录", async () => {
    await ensureWorktree(work, dirOf("t1"), "release", "导出报表", { now: DAY });
    git(work, "switch", "-c", "other-branch");
    expect(git(dirOf("t1"), "branch", "--show-current")).toBe("feature-导出报表-20261123");
    fs.writeFileSync(path.join(dirOf("t1"), "mine.txt"), "x");
    expect(git(work, "status", "--porcelain")).toBe("");
  });

  it("两个任务各有各的分支和目录，互不影响；同名分支被占用就加序号", async () => {
    const a = await ensureWorktree(work, dirOf("t1"), "release", "导出报表", { now: DAY });
    const b = await ensureWorktree(work, dirOf("t2"), "release", "导出报表", { now: DAY });
    expect(a.branch).toBe("feature-导出报表-20261123");
    expect(b).toMatchObject({ ok: true, branch: "feature-导出报表-20261123-2" });
    expect(b.skipped).toContain("已被占用");
    fs.writeFileSync(path.join(dirOf("t1"), "only-a.txt"), "x");
    expect(fs.existsSync(path.join(dirOf("t2"), "only-a.txt"))).toBe(false);
    expect(git(dirOf("t2"), "status", "--porcelain")).toBe("");
  });

  it("已经建过：直接复用，里面的改动原样保留", async () => {
    await ensureWorktree(work, dirOf("t1"), "release", "导出报表", { now: DAY });
    fs.writeFileSync(path.join(dirOf("t1"), "mine.txt"), "x");
    const again = await ensureWorktree(work, dirOf("t1"), "release", "导出报表", { now: DAY });
    expect(again).toMatchObject({ ok: true, reused: true, branch: "feature-导出报表-20261123" });
    expect(fs.existsSync(path.join(dirOf("t1"), "mine.txt"))).toBe(true);
  });

  it("目录已存在但不是这个仓库的工作区：不动它，报错", async () => {
    fs.mkdirSync(dirOf("t1"), { recursive: true });
    fs.writeFileSync(path.join(dirOf("t1"), "x.txt"), "x");
    const r = await ensureWorktree(work, dirOf("t1"), "release", "导出报表", { now: DAY });
    expect(r.ok).toBe(false);
    expect(fs.readFileSync(path.join(dirOf("t1"), "x.txt"), "utf8")).toBe("x");
  });

  it("目录被手动删了、git 里还留着登记：重新建", async () => {
    await ensureWorktree(work, dirOf("t1"), "release", "导出报表", { now: DAY });
    fs.rmSync(dirOf("t1"), { recursive: true, force: true });
    const r = await ensureWorktree(work, dirOf("t1"), "release", "导出报表", { now: DAY });
    expect(r).toMatchObject({ ok: true, branch: "feature-导出报表-20261123" });
    expect(fs.existsSync(path.join(dirOf("t1"), "a.txt"))).toBe(true);
  });

  it("只读仓库（detach）：不建分支，游离在基线分支最新代码上", async () => {
    const r = await ensureWorktree(work, dirOf("ro"), "release", "导出报表", { now: DAY, detach: true });
    expect(r.ok).toBe(true);
    expect(r.branch).toBeUndefined();
    expect(git(dirOf("ro"), "branch", "--show-current")).toBe("");
    expect(git(work, "branch", "--list", "feature-*")).toBe("");
  });

  it("找不到基线分支：报错，什么都不建", async () => {
    const r = await ensureWorktree(work, dirOf("t1"), "nope", "导出报表", { now: DAY });
    expect(r.ok).toBe(false);
    expect(fs.existsSync(dirOf("t1"))).toBe(false);
  });

  it("不是 git 仓库：报错", async () => {
    const d = path.join(root, "plain");
    fs.mkdirSync(d);
    expect((await ensureWorktree(d, dirOf("t1"), "main", "x")).ok).toBe(false);
  });

  it("删除：干净的工作区删掉（分支保留）；有未提交改动的拒绝，目录原样留着", async () => {
    await ensureWorktree(work, dirOf("t1"), "release", "导出报表", { now: DAY });
    await ensureWorktree(work, dirOf("t2"), "release", "导出报表", { now: DAY });
    fs.writeFileSync(path.join(dirOf("t2"), "wip.txt"), "x");
    expect((await removeWorktree(work, dirOf("t1"))).ok).toBe(true);
    expect(fs.existsSync(dirOf("t1"))).toBe(false);
    expect(git(work, "branch", "--list", "feature-导出报表-20261123")).toContain("feature-导出报表-20261123");
    const r = await removeWorktree(work, dirOf("t2"));
    expect(r.ok).toBe(false);
    expect(fs.existsSync(path.join(dirOf("t2"), "wip.txt"))).toBe(true);
  });
});

describe("taskDirs：任务各仓库的独立工作区目录", () => {
  it("只包含还关联着的、有工作区的仓库", () => {
    expect(taskDirs({ repos: ["a", "b"], worktrees: { a: { path: "/x/a" }, c: { path: "/x/c" } } })).toEqual({ a: "/x/a" });
    expect(taskDirs({ repos: ["a"] })).toEqual({});
  });
});

describe("isolationNote：告诉 AI 它在隔离工作区里", () => {
  it("没有独立工作区就不说", () => expect(isolationNote([])).toBe(""));
  it("列出目录和分支，并禁止动基线分支 / 原仓库目录", () => {
    const s = isolationNote([{ name: "demo", path: "/w/t1/demo", branch: "feature-x-20261123" }]);
    expect(s).toContain("/w/t1/demo");
    expect(s).toContain("feature-x-20261123");
    expect(s).toContain("不要自己 checkout");
    expect(s).toContain("git branch -f");
  });
});
