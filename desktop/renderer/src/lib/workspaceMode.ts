/** 任务的运行方式（参照 Flowship，但原仓模式改为「跟随当前分支」，不固定任务分支再催 AI 切回） */
export type WorkspaceMode = "isolated" | "in-repo";

/** 这个任务是不是在「原仓共用」：直接使用登记的原仓目录 + 当前分支（和 IDE 打开的是同一份） */
export const isInRepo = (t: { workspaceMode?: WorkspaceMode }): boolean => t.workspaceMode === "in-repo";

/** 新任务默认模式：设置里 isolateWorktreeDefault === false 用原仓，否则隔离工作区（默认） */
export const defaultWorkspaceMode = (cfg: { isolateWorktreeDefault?: boolean } | null | undefined): WorkspaceMode => (cfg?.isolateWorktreeDefault === false ? "in-repo" : "isolated");

/** 任务页手动切换运行方式：原仓共用 → 隔离；隔离（含未定、按隔离跑的）→ 原仓共用 */
export const toggleWorkspaceMode = (t: { workspaceMode?: WorkspaceMode }): WorkspaceMode => (isInRepo(t) ? "isolated" : "in-repo");

/** 原仓模式：每次发消息前附在消息后面的事实说明（当前分支 / 未提交改动）+ 规矩（不自己切分支、git 副作用先问） */
export function inRepoNote(repos: Array<{ name: string; dir: string; branch?: string; dirty?: boolean }>): string {
  if (!repos.length) return "";
  const lines = repos.map(r => `- ${r.name}（${r.dir}）：当前分支 ${r.branch ?? "游离 HEAD"}${r.dirty ? "，有未提交改动" : ""}`);
  return [
    "【原仓运行】本任务直接在登记的仓库原目录里工作（和用户在 IDE 里打开的是同一份），不建隔离工作区、不新建任务分支：",
    ...lines,
    "- 直接在当前分支上工作即可；commit / push / 新建或切换分支 / stash / reset 等有持久影响或会改变工作区的 git 操作，动手前先让用户确认；",
    "- 如果当前分支和任务预期不符（或要把改动落到另一个分支）：先用一两句话说清并让用户确认，不要自行切分支。",
  ].join("\n");
}

/** 隔离工作区模式：分支被切走且自动切回失败时附在消息后面的提醒（照着 Flowship 的〈分支漂移〉段） */
export function isolatedDriftNote(bad: string[]): string {
  if (!bad.length) return "";
  return [
    "【分支提醒】系统检测到下面仓库的工作区当前分支和任务分支不一致（多半是手动 / 在 IDE 里切走了）：",
    ...bad.map(s => `- ${s}`),
    "- 如果这条消息要**改文件 / 提交**：动手前先逐仓切回任务分支（git -C <工作区目录> switch <任务分支>）并用 git -C <目录> branch --show-current 确认；切不过去（未提交改动冲突等）→ 不要 stash / reset / force，调 ask_user 把情况告诉用户等他处理；确认没在任务分支上之前绝不在当前分支改代码。",
    "- 如果这条消息只是提问、不需要改文件：直接回答即可，不用切分支。",
  ].join("\n");
}
