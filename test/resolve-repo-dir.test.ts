import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { resolveRepoDir, safeRepoDirName, sameGitRepo } from "../src/tools/git";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]) {
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, stdio: "pipe" });
}

describe("resolveRepoDir 任务 worktree", () => {
  it("点了仓库名时优先用同任务下的 worktree，不落到登记原路径", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mh-repo-"));
    dirs.push(tmp);
    const main = path.join(tmp, "main");
    fs.mkdirSync(main);
    git(main, "init", "-q");
    fs.writeFileSync(path.join(main, "a.txt"), "1\n");
    git(main, "add", "-A");
    git(main, "commit", "-q", "-m", "i");

    const task = path.join(tmp, "worktrees", "t1");
    const wtName = safeRepoDirName("wk-crm");
    const wt = path.join(task, wtName);
    fs.mkdirSync(task, { recursive: true });
    git(main, "worktree", "add", "-q", wt, "HEAD");

    const repos = { "wk-crm": { path: main } };
    expect(sameGitRepo(wt, main)).toBe(true);
    expect(resolveRepoDir(wt, repos, "wk-crm").toLowerCase()).toBe(wt.toLowerCase());
    expect(resolveRepoDir(wt, repos, "wk-crm").toLowerCase()).not.toBe(main.toLowerCase());
  });
});
