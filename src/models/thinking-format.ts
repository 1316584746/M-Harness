/**
 * 按 Flowship / pi-ai 的思路：从 baseURL（+ 模型名）推断 OpenAI 兼容层的思考格式，
 * 请求侧补厂商私有字段，回传侧保证 reasoning_content 不丢。
 * 用户在 extraBody 里已经写过的键一律不覆盖。
 */

export type ThinkingFormat = "openai" | "deepseek" | "zai" | "qwen" | "openrouter";

export interface OpenAICompatProfile {
  thinkingFormat: ThinkingFormat;
  /** DeepSeek 等：多轮 assistant 即使没思考也要带 reasoning_content（可空串） */
  requiresReasoningContentOnAssistantMessages: boolean;
  /**
   * OpenCode Zen/Go 等：思考开关由服务端/模型决定，不要擅自塞 thinking.enabled
   *（Flowship 也是靠 reasoningEffort，不是默认全开）
   */
  skipAutoThinkingRequest?: boolean;
}

export function detectOpenAICompat(baseURL: string, model = ""): OpenAICompatProfile {
  const u = baseURL.toLowerCase();
  const m = model.toLowerCase();
  const isZai = u.includes("bigmodel.cn") || u.includes("api.z.ai");
  const isDeepSeekHost = u.includes("deepseek.com");
  const isOpenCode = u.includes("opencode.ai");
  const isQwen = u.includes("dashscope.aliyuncs.com");
  const isOpenRouter = u.includes("openrouter.ai");
  // OpenCode 上的 deepseek-* 与直连 DeepSeek 一样要回传 reasoning_content（见 pi-ai opencode 目录 compat）
  const deepseekModel = m.includes("deepseek");
  const asDeepSeek = isDeepSeekHost || (isOpenCode && deepseekModel);

  const thinkingFormat: ThinkingFormat = asDeepSeek
    ? "deepseek"
    : isZai
      ? "zai"
      : isQwen
        ? "qwen"
        : isOpenRouter
          ? "openrouter"
          : "openai";
  return {
    thinkingFormat,
    requiresReasoningContentOnAssistantMessages: asDeepSeek,
    skipAutoThinkingRequest: isOpenCode,
  };
}

/**
 * 模型名明确是「思考版」时才往请求里塞开启思考的字段。
 * 普通 chat / flash / glm-4.x 默认对话模型不要强开：强开会让首 token 前空转很久，还容易刷出大段无用草稿。
 * 用户要开思考，在 extraBody 里自己写（或换 reasoner / thinking 型号）。
 */
export function applyThinkingRequest(
  body: Record<string, unknown>,
  profile: OpenAICompatProfile,
  model: string,
): void {
  if (profile.skipAutoThinkingRequest) return;
  if (!modelLooksReasoning(model)) return;
  const fmt = profile.thinkingFormat;
  if (fmt === "zai") {
    if (body.thinking === undefined) body.thinking = { type: "enabled", clear_thinking: false };
  } else if (fmt === "deepseek") {
    if (body.thinking === undefined) body.thinking = { type: "enabled" };
  } else if (fmt === "qwen") {
    if (body.enable_thinking === undefined) body.enable_thinking = true;
  }
  // openrouter / openai：各模型字段差异大，只靠用户 extraBody，不在这里猜
}

/** 只有名字里明确带思考/推理档的型号才自动开；deepseek-v / glm-4.6 / kimi-k 这类默认可对话型号不硬开 */
function modelLooksReasoning(model: string): boolean {
  return /reasoner|r1\b|thinking|glm-z1|\bo[1-4](-|$)|o3-|o4-/i.test(model);
}
