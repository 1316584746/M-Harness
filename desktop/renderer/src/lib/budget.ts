/**
 * 只读步骤的「探索预算」：一次最多调多少次工具（Cursor 外部 Agent 与 OpenCode 等本地模型 loop 都会生效）。
 * 到数就叫停，让它基于已经读到的信息直接写产物（缺的写进「待确认」）。
 * 实测方案设计一轮能调到 70~100 次工具，大部分是重复读同一批文件、反复 grep，token 也是跟着这个涨。
 *
 * 只给不改代码的步骤设（分析 / 方案 / CR / 上线检查）；进行开发、联调、提测要真的动手，不设上限。
 * 自定义动作、自由对话也不设。
 *
 * revise：已有产物上的改稿 / 追问同步——预算压到约四成，避免再整仓重探拖到七八分钟。
 */
export const TOOL_BUDGET: Record<string, number> = {
  analysis: 35,
  plan: 50,
  review: 40,
  release: 35,
};

/**
 * 内置步骤不挂插件工具：分析 / 方案 / 开发 / CR / 联调 / 提测 / 上线检查都只用读写文件、搜索、终端和内置的 git 工具，
 * 用不到 GitLab / SSH / xxl-job 这些插件；每一轮请求都带上几十个工具说明，只会让每一步更慢、也更容易乱调。
 * 自定义动作和自由对话照旧挂（那里用户可能真要查库、连服务器）。
 */
const BUILTIN_STEPS = new Set(["analysis", "plan", "build", "review", "dev", "ship", "release"]);
export const skipPluginsFor = (stepId?: string): boolean => !!stepId && BUILTIN_STEPS.has(stepId);

export type BudgetMode = "full" | "revise";

export const toolBudgetFor = (stepId?: string, mode: BudgetMode = "full"): number | undefined => {
  const n = stepId ? TOOL_BUDGET[stepId] : undefined;
  if (n == null) return undefined;
  if (mode === "revise") return Math.max(15, Math.round(n * 0.4));
  return n;
};
