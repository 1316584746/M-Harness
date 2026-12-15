/**
 * 只读步骤的「探索预算」：一次最多调多少次工具（Cursor 外部 Agent 与 OpenCode 等本地模型 loop 都会生效）。
 * 到数就叫停，让它基于已经读到的信息直接写产物（缺的写进「待确认」）。
 * 实测方案设计一轮能调到 70~100 次工具，大部分是重复读同一批文件、反复 grep，token 也是跟着这个涨。
 *
 * 只给不改代码的步骤设（分析 / 方案 / CR / 上线检查）；进行开发、联调、提测要真的动手，不设上限。
 * 自定义动作、自由对话一般不设；但「都改了吗」这类短确认会单独给很小预算。
 *
 * revise：已有产物上的改稿 / 追问同步——预算压到约四成，避免再整仓重探拖到七八分钟。
 */
export const TOOL_BUDGET: Record<string, number> = {
  analysis: 35,
  plan: 50,
  review: 40,
  release: 35,
};

/** 「都改了吗 / 改完了吗」这类短确认：应靠对话 / git status 几秒答完，不要整仓重探 */
const STATUS_CHECK =
  /^(?:都)?(?:已经)?(?:都)?(?:修改|改(?:完|好)?|做完|完成)(?:了|完|好)?(?:了)?(?:吗|麼|没|了吗)?[？?]*$|^(?:改没改|是否(?:已)?(?:修改|改完)|改完了吗|都修改了)[？?]*$/i;

export function isStatusCheck(text: string): boolean {
  const t = text
    .replace(/\[[^\]]*群[^\]]*\]/g, "")
    .replace(/【[^】]*】/g, "")
    .replace(/\s+/g, "")
    .trim();
  if (!t || t.length > 24) return false;
  return STATUS_CHECK.test(t) || /^(都)?修改了[？?]?$/.test(t);
}

/** 短确认：git status / 看一眼 diff 就够 */
export const STATUS_CHECK_BUDGET = 6;
/**
 * 自由对话（无推进步骤）：硬上限，兼底防止无限探索。
 * 真正让对话变快的是「上下文 / 工具定义不超预算 + 历史只带结论」（见 src/core/context.ts、src/runtime.ts），
 * 这里只是最后一道护卫：到数就收尾，但 30 次足够一次正常的追问 / 小改动。
 */
export const CHAT_BUDGET = 30;
/** 已有产物上的改稿、但步骤本身不设预算时（如开发追问） */
export const REVISE_CHAT_BUDGET = 18;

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

/**
 * 要真的动手的步骤（改代码 / commit / push / 建 MR / 合并）：无论是不是在已有产物上重做，都不设探索预算。
 * 否则「同一轮再跑一次」会被当成改稿给 18 次预算，到数就「不能再调任何工具 / 只能写产物」——
 * 结果就是卡在「请你确认要提交的文件」上，commit / push / MR 全做不了（2026-12-15 实际碰到）。
 */
export const ACTION_STEP_IDS = new Set(["build", "dev", "ship"]);
export const hasNoExploreBudget = (stepId?: string): boolean => !!stepId && ACTION_STEP_IDS.has(stepId);
