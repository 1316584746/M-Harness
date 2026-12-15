import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { commitPendingFiles, pendingChanges } from "../src/tools/git";

const roots: string[] = [];
const git = (cwd: string, ...a: string[]) => {
  const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};

function repo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mh-commit-"));
  roots.push(dir);
  git(dir, "init", "-q");
  fs.writeFileSync(path.join(dir, "a.txt"), "one\n");
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "init");
  return dir;
}

afterAll(() => {
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true });
});

describe("pendingChanges：列工作区里还没提交的改动", () => {
  it("修改 / 新增 / 未跟踪都列出来，带分支名", async () => {
    const dir = repo();
    fs.writeFileSync(path.join(dir, "a.txt"), "two\n");
    fs.writeFileSync(path.join(dir, "new.txt"), "n\n");
    fs.mkdirSync(path.join(dir, "src"));
    fs.writeFileSync(path.join(dir, "src", "b.ts"), "x\n");
    const p = await pendingChanges(dir);
    expect(p.isRepo).toBe(true);
    expect(p.branch).toBeTruthy();
    const paths = p.files.map(f => f.path).sort();
    expect(paths).toEqual(["a.txt", "new.txt", "src/b.ts"]);
    expect(p.files.find(f => f.path === "new.txt")?.status).toBe("??");
    expect(p.files.find(f => f.path === "a.txt")?.status).toBe("M");
  });

  it("干净的工作区返回空清单；不是 git 目录带 error", async () => {
    const dir = repo();
    expect((await pendingChanges(dir)).files).toEqual([]);
    const plain = fs.mkdtempSync(path.join(os.tmpdir(), "mh-nogit-"));
    roots.push(plain);
    const r = await pendingChanges(plain);
    expect(r.isRepo).toBe(false);
    expect(r.error).toBeTruthy();
  });
});

describe("commitPendingFiles：只提交列出的文件", () => {
  it("列出的提交掉并返回短 hash，没列的留在工作区", async () => {
    const dir = repo();
    fs.writeFileSync(path.join(dir, "a.txt"), "two\n");
    fs.writeFileSync(path.join(dir, "other.txt"), "keep me\n");
    const r = await commitPendingFiles(dir, "feat: demo", ["a.txt"]);
    expect(r.ok).toBe(true);
    expect(r.hash).toMatch(/^[0-9a-f]{6,}$/);
    expect(git(dir, "log", "-1", "--pretty=%s")).toBe("feat: demo");
    // 只提交了 a.txt：other.txt 还在未提交清单里
    expect((await pendingChanges(dir)).files.map(f => f.path)).toEqual(["other.txt"]);
  });

  it("新文件（未跟踪）和删除也能一起提交", async () => {
    const dir = repo();
    fs.writeFileSync(path.join(dir, "added.txt"), "n\n");
    fs.rmSync(path.join(dir, "a.txt"));
    const r = await commitPendingFiles(dir, "chore: tidy", ["added.txt", "a.txt"]);
    expect(r.ok).toBe(true);
    expect(git(dir, "show", "--name-only", "--pretty=").split("\n").filter(Boolean).sort()).toEqual(["a.txt", "added.txt"]);
    expect((await pendingChanges(dir)).files).toEqual([]);
  });

  it("提交说明为空 / 没有文件 → 失败且不动仓库", async () => {
    const dir = repo();
    fs.writeFileSync(path.join(dir, "a.txt"), "two\n");
    expect((await commitPendingFiles(dir, "  ", ["a.txt"])).ok).toBe(false);
    expect((await commitPendingFiles(dir, "feat: x", [])).ok).toBe(false);
    expect((await pendingChanges(dir)).files.map(f => f.path)).toEqual(["a.txt"]);
  });
});
