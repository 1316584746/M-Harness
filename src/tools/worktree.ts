import fs from "node:fs";
import path from "node:path";
import { branchNameFromTemplate, branchNamePattern, branchSlug, detectBaseBranch, repoStatus, runGit } from "./git";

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
 * 老任务迁移：这个任务自己的开发分支（feature-需求名称-*）已经存在时，让独立工作区直接用它，而不是另起一个新分支。
 * - 分支没人占用（没被仓库目录或别的工作区检出）：直接在新目录里检出它；
 * - 分支正被仓库目录检出（任务的代码和没提交的改动都在那里）：把没提交的改动（含新文件）暂存，仓库目录退回基线分支
 *   （没有本地基线就脱离到当前提交），在新目录里检出这个分支，再把暂存的改动放回去——代码和改动原样搬过去，一样不丢；
 *   中途哪一步失败都会还原仓库目录。
 * 找不到这个任务的分支就返回 undefined，由调用方照常新建。
 */
async function adoptBranch(repoDir: string, taskDir: string, base: string, title: string, opts: BranchOpts = {}): Promise<WorktreeResult | undefined> {
  // 老约定 feature-需求名称-* 或当前模板对应的同名系列都算这个任务的分支
  const legacy = `feature-${branchSlug(title) || "dev"}-`;
  const own = opts.storyId || opts.template ? branchNamePattern(opts.template, { storyId: opts.storyId, taskTitle: title, username: opts.username, now: opts.now }) : undefined;
  const refs = await runGit(["for-each-ref", "--format=%(refname:short)", "--sort=-committerdate", "refs/heads"], repoDir, undefined, 20);
  const mine = refs.out
    .split(/\r?\n/)
    .map(s => s.trim())
    .filter(b => b && (b.startsWith(legacy) || (own ? own.test(b) : false)));
  if (!mine.length) return undefined;
  const wts = await listWorktrees(repoDir);
  const main = wts[0];
  const inMain = main?.branch && mine.includes(main.branch) ? main.branch : undefined;
  const usedElsewhere = new Set(wts.slice(1).map(w => w.branch).filter((b): b is string => !!b));
  const free = mine.find(b => b !== inMain && !usedElsewhere.has(b));
  const branch = inMain ?? free;
  if (!branch) return undefined;
  fs.mkdirSync(path.dirname(taskDir), { recursive: true });
  const add = () => runGit(["worktree", "add", taskDir, branch], repoDir, undefined, 120);
  if (!inMain) {
    const r = await add();
    return r.code === 0 ? { ok: true, path: path.resolve(taskDir), branch, base, created: true, reused: true } : undefined;
  }

  const st = await repoStatus(repoDir);
  const dirty = st.changed > 0;
  const stashMsg = `m-harness-adopt-${Date.now()}`;
  if (dirty) {
    const s = await runGit(["stash", "push", "-u", "-m", stashMsg], repoDir, undefined, 120);
    if (s.code !== 0) return { ok: false, base, error: `没能暂存仓库目录里没提交的改动，没有动它：${last(s.err || s.out)}` };
  }
  const restore = async () => {
    await runGit(["switch", branch], repoDir, undefined, 60);
    if (dirty) await runGit(["stash", "pop"], repoDir, undefined, 120);
  };
  const hasLocalBase = (await runGit(["rev-parse", "--verify", "--quiet", `refs/heads/${base}`], repoDir, undefined, 15)).code === 0;
  const off = await runGit(hasLocalBase ? ["switch", base] : ["switch", "--detach"], repoDir, undefined, 60);
  if (off.code !== 0) {
    await restore();
    return { ok: false, base, error: `没能让仓库目录让出分支 ${branch}：${last(off.err || off.out)}（已原样还原）` };
  }
  const r = await add();
  if (r.code !== 0) {
    await restore();
    return { ok: false, base, error: `创建工作区失败：${last(r.err || r.out)}（仓库目录已原样还原）` };
  }
  let skipped: string | undefined;
  if (dirty) {
    const pop = await runGit(["stash", "pop"], taskDir, undefined, 120);
    if (pop.code !== 0) skipped = `没提交的改动没能自动放回，还在暂存里（git stash list 里的 ${stashMsg}）：${last(pop.err || pop.out)}`;
  }
  return { ok: true, path: path.resolve(taskDir), branch, base, created: true, reused: true, skipped };
}

/**
 * 保证这个任务在 taskDir 有一个独立工作区：
 * - 已经有了就直接用（不动里面的任何东西）；
 * - 没有就基于基线分支最新的代码（优先 origin/<基线>）新建：feature-需求名称-日期 分支 + 工作区目录；
 *   分支名已被占用（别的任务 / 你自己的目录正在用同一个分支）就在后面加序号，不去动占用方；
 * - detach：只读仓库用，不建分支，只在基线分支最新代码上开一个只读的游离工作区；
 * - 不会改仓库原来那个目录：不切分支、不 stash、不 pull，你在 IDEA 里的状态原样不动。
 */
export interface BranchOpts {
  /** 需求工作项 id：模板里的 {storyId}，同一需求多仓用同名分支 */
  storyId?: string;
  /** git user.name：模板里的 {username} */
  username?: string;
  /** 分支名模板（仓库自己的优先，其次全局）；不传用默认 feature/{storyId}-{taskTitle} */
  template?: string;
  now?: Date;
}

export async function ensureWorktree(
  repoDir: string,
  taskDir: string,
  configuredBase: string | undefined,
  title: string,
  opts: { signal?: AbortSignal; env?: Record<string, string>; detach?: boolean; adopt?: boolean } & BranchOpts = {},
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

  // 老任务（以前直接在仓库目录里开发的）：把它自己的开发分支和没提交的改动搬进独立工作区，不用重新来过
  if (opts.adopt && !opts.detach) {
    const r = await adoptBranch(repoDir, taskDir, base, title, opts);
    if (r) return r;
  }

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

  const vars = { storyId: opts.storyId, taskTitle: title, username: opts.username, now: opts.now };
  const wanted = branchNameFromTemplate(opts.template, vars);
  const own = branchNamePattern(opts.template, vars);
  const existingLocal = (await runGit(["for-each-ref", "--format=%(refname:short)", "--sort=-committerdate", "refs/heads"], repoDir, undefined, 20)).out.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const used = new Set((await listWorktrees(repoDir)).map(w => w.branch).filter((b): b is string => !!b));
  // 同名分支已经有了、而且没人在用（上次建过又删了工作区；或模板里带日期时之前建的旧名）：直接用它
  const reusable = await exists(`refs/heads/${wanted}`)
    ? wanted
    : existingLocal.find(b => own.test(b) && !used.has(b));
  if (reusable && !used.has(reusable)) {
    const r = await add([taskDir, reusable]);
    if (r.code !== 0) return { ok: false, base, error: `用已有的分支 ${reusable} 创建工作区失败：${last(r.err || r.out)}` };
    return { ok: true, path: path.resolve(taskDir), branch: reusable, base, created: true, reused: true, skipped: skipped() };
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
