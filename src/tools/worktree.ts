import fs from "node:fs";
import path from "node:path";
import { detectBaseBranch, featureBranchName, repoStatus, runGit } from "./git";

/**
 * 每个任务一个独立的工作区（git worktree）。
 * 以前所有关联了同一个仓库的任务共用仓库那一个目录：在 IDEA 里切分支、或者别的任务切分支，所有任务都跟着变，
 * 一个任务的改动还会算进另一个任务的「已编辑 N 个文件」。现在每个任务在自己的目录里、自己的分支上干活，互不影响，
 * 你在 IDEA 里怎么切分支都不会碰到它们（它们共用仓库的对象库，不占多少磁盘）。
 */

export interface WorktreeResult {
  ok: boolean;
  /** 工作区目录 */
  path?: string;
  /** 工作区所在的分支（只读仓库是游离的，没有分支） */
  branch?: string;
  /** 基线分支 */
  base?: string;
  /** 这次新建的 */
  created?: boolean;
  /** 已经有了，直接用 */
  reused?: boolean;
  /** 提醒（没拉到最新、分支名被占用换了名字等） */
  skipped?: string;
  error?: string;
}

const norm = (p: string) => path.resolve(p).replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
const last = (s: string) => s.trim().split("\n").slice(-1)[0];

/** 仓库里所有工作区：目录 → 所在分支（没有分支的是 undefined） */
async function listWorktrees(repoDir: string): Promise<Array<{ dir: string; branch?: string }>> {
  const r = await runGit(["worktree", "list", "--porcelain"], repoDir, undefined, 20);
  if (r.code !== 0) return [];
  const out: Array<{ dir: string; branch?: string }> = [];
  for (const block of r.out.split(/\r?\n\r?\n/)) {
    const dir = /^worktree (.+)$/m.exec(block)?.[1];
    if (!dir) continue;
    out.push({ dir, branch: /^branch refs\/heads\/(.+)$/m.exec(block)?.[1]?.trim() });
  }
  return out;
}

/**
 * 保证这个任务在 taskDir 有一个独立工作区：
 * - 已经有了就直接用（不动里面的任何东西）；
 * - 没有就基于基线分支最新的代码（优先 origin/<基线>）新建：feature-需求名称-日期 分支 + 工作区目录；
 *   分支名已被占用（别的任务 / 你自己的目录正在用同一个分支）就在后面加序号，不去动占用方；
 * - detach：只读仓库用，不建分支，只在基线分支最新代码上开一个只读的游离工作区；
 * - 不会改仓库原来那个目录：不切分支、不 stash、不 pull，你在 IDEA 里的状态原样不动。
 */
export async function ensureWorktree(
  repoDir: string,
  taskDir: string,
  configuredBase: string | undefined,
  title: string,
  opts: { signal?: AbortSignal; env?: Record<string, string>; now?: Date; detach?: boolean } = {},
): Promise<WorktreeResult> {
  const st = await repoStatus(repoDir);
  if (!st.exists) return { ok: false, error: "仓库目录不存在" };
  if (st.error) return { ok: false, error: st.error };

  // 目录已经是这个仓库的工作区：直接用
  if (fs.existsSync(taskDir) && fs.readdirSync(taskDir).length) {
    const mine = (await listWorktrees(repoDir)).find(w => norm(w.dir) === norm(taskDir));
    if (mine) return { ok: true, path: path.resolve(taskDir), branch: mine.branch, reused: true };
    return { ok: false, error: `${taskDir} 已存在，但不是这个仓库的工作区，没有动它` };
  }
  // 目录被手动删过、git 里还留着登记：先清理，不然同名分支会被当成「已被占用」
  await runGit(["worktree", "prune"], repoDir, undefined, 20);

  const base = await detectBaseBranch(repoDir, configuredBase);
  if (!base) return { ok: false, error: "没有找到基线分支（可以在设置里给这个仓库填基线分支）" };

  const notes: string[] = [];
  const hasRemote = (await runGit(["remote"], repoDir, undefined, 15)).out.trim().length > 0;
  if (hasRemote) {
    const f = await runGit(["fetch", "--prune", "origin"], repoDir, opts.signal, 120, opts.env);
    if (f.code !== 0) notes.push(`没能拉取远端（${last(f.err || f.out) || "网络或权限问题"}），用的是本地已有的 ${base}`);
  }
  const exists = async (ref: string) => (await runGit(["rev-parse", "--verify", "--quiet", ref], repoDir, undefined, 15)).code === 0;
  const start = (await exists(`refs/remotes/origin/${base}`)) ? `origin/${base}` : (await exists(`refs/heads/${base}`)) ? base : undefined;
  if (!start) return { ok: false, base, error: `找不到基线分支 ${base}（本地和远端都没有）` };

  fs.mkdirSync(path.dirname(taskDir), { recursive: true });
  const add = (args: string[]) => runGit(["worktree", "add", ...args], repoDir, opts.signal, 120);
  const skipped = () => (notes.length ? notes.join("；") : undefined);

  if (opts.detach) {
    const r = await add(["--detach", taskDir, start]);
    if (r.code !== 0) return { ok: false, base, error: `创建工作区失败：${last(r.err || r.out)}` };
    return { ok: true, path: path.resolve(taskDir), base, created: true, skipped: skipped() };
  }

  const wanted = featureBranchName(title, opts.now);
  const used = new Set((await listWorktrees(repoDir)).map(w => w.branch).filter((b): b is string => !!b));
  // 同名分支已经有了、而且没人在用（比如上次建过又删了工作区）：接着用它
  if ((await exists(`refs/heads/${wanted}`)) && !used.has(wanted)) {
    const r = await add([taskDir, wanted]);
    if (r.code !== 0) return { ok: false, base, error: `用已有的分支 ${wanted} 创建工作区失败：${last(r.err || r.out)}` };
    return { ok: true, path: path.resolve(taskDir), branch: wanted, base, created: true, reused: true, skipped: skipped() };
  }
  let name = wanted;
  for (let i = 2; (await exists(`refs/heads/${name}`)) || used.has(name); i++) name = `${wanted}-${i}`;
  if (name !== wanted) notes.push(`分支 ${wanted} 已被占用（别的任务或你自己的目录在用），这个任务用 ${name}`);
  const r = await add(["-b", name, "--no-track", taskDir, start]);
  if (r.code !== 0) return { ok: false, base, error: `基于 ${start} 新建 ${name} 和工作区失败：${last(r.err || r.out)}` };
  return { ok: true, path: path.resolve(taskDir), branch: name, base, created: true, skipped: skipped() };
}

/** 删掉任务的工作区目录。有未提交的改动 git 会拒绝，原样带回原因（分支留着，已提交的东西不丢） */
export async function removeWorktree(repoDir: string, taskDir: string): Promise<{ ok: boolean; error?: string }> {
  if (!fs.existsSync(taskDir)) {
    await runGit(["worktree", "prune"], repoDir, undefined, 20);
    return { ok: true };
  }
  const r = await runGit(["worktree", "remove", taskDir], repoDir, undefined, 60);
  return r.code === 0 ? { ok: true } : { ok: false, error: last(r.err || r.out) || `git 退出码 ${r.code}` };
}
