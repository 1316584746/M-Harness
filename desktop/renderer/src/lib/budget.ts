/**
 * 工具调用不再设任何次数上限（原来的「探索预算」已取消）：
 * 只要模型账号还有额度、整体没超时、没被用户停止，就可以一直调工具。
 * 这里只留两个跟次数无关的小工具：短确认识别（只影响一句速度提示）与内置步骤不挂插件。
 */

/** 「都改了吗 / 改完了吗」这类短确认：应靠对话 / git status 几秒答完，不要整仓重探（只给一句提示，不限制工具） */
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

/**
 * 内置步骤不挂插件工具：分析 / 方案 / 开发 / CR / 联调 / 提测 / 上线检查都只用读写文件、搜索、终端和内置的 git 工具，
 * 用不到 GitLab / SSH / xxl-job 这些插件；每一轮请求都带上几十个工具说明，只会让每一步更慢、也更容易乱调。
 * 自定义动作和自由对话照旧挂（那里用户可能真要查库、连服务器）。
 */
const BUILTIN_STEPS = new Set(["analysis", "plan", "build", "review", "dev", "ship", "release"]);
export const skipPluginsFor = (stepId?: string): boolean => !!stepId && BUILTIN_STEPS.has(stepId);
