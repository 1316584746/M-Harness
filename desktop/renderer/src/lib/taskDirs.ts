/** 任务在某个仓库里的独立工作区（git worktree）：目录 + 所在分支 */
export interface TaskWorktree {
  path: string;
  branch?: string;
}

/** 任务各仓库的独立工作区目录（仓库名 → 目录），只含还关联着的仓库 */
export function taskDirs(t: { repos: string[]; worktrees?: Record<string, TaskWorktree> }): Record<string, string> {
  return Object.fromEntries(t.repos.filter(n => t.worktrees?.[n]?.path).map(n => [n, t.worktrees![n].path]));
}

/**
 * 给 AI 的「隔离工作区」说明：这些目录是系统为这个任务专门检出的 git worktree，不是用户在 IDEA 里打开的那个仓库目录。
 * worktree 和原仓库共用同一份分支，AI 在里面乱动基线分支会连原仓库一起改掉，所以要把规矩讲清楚。
 */
export function isolationNote(items: Array<{ name: string; path: string; branch?: string }>): string {
  if (!items.length) return "";
  return [
    "⚠️ 任务隔离工作区（git worktree）：下面这些目录是系统为本任务专门检出的，不是用户在 IDEA 里打开的原仓库目录，改动互不影响：",
    ...items.map(i => `  - ${i.name}：${i.path}${i.branch ? `（任务分支 ${i.branch}）` : ""}`),
    "  - 改代码、跑 git、读文件一律用上面这些 path；git_repos 返回的 path 也是这里。不要用设置里登记的 IDEA 原路径（例如 E:\\IDEA\\…），那是另一份目录；",
    "  - 上面列出的每个隔离工作区都已绑成可写根（不只会话主目录的那一个仓）：要改哪个仓就用哪个仓的 path——文件工具给该仓工作区的绝对路径，git 工具给仓库名。不要因为自己当前在别的仓目录里就说这个仓只能只读、改不了或要另开一个任务；同一个任务关联的仓库都在本任务里改完；若你自带的文件编辑工具只认会话主目录、拒绝往其它工作区写，就用终端命令按上面的绝对路径写（或用软件挂的文件工具），不要改 IDEA 原路径、也不要说改不了；",
    "  - 排查问题、搜代码、核对结论时别只看当前目录这一个仓：对上面列的每个工作区用绝对路径各查一遍（终端 rg 就给各仓工作区路径），主仓没找到不等于没有——逐仓核对完再下结论，结论里注明证据出自哪个仓；",
    "  - 任务分支已经检出好：不要自己 checkout / switch 到别的分支，也不要 cd 到原仓库目录去改代码；",
    "  - git 的 status / diff / add / commit / push 在这里照常用；但它和原仓库共用同一份分支，所以绝不能在这里创建、重置、移动本地基线分支（git checkout -B / git branch -f / git reset 到基线分支）——会连原仓库的同名分支一起改掉；要基线的内容用 origin/<基线分支>；",
    "  - 已被原仓库或别的任务检出的分支无法直接 checkout；要基于某个分支 / 提交工作，用 git checkout -b <新分支名> <起点>；",
    "  - 依赖目录（node_modules、target 等被忽略的文件）不在这里，需要时自己安装。",
  ].join("\n");
}