/**
 * 按 Flowship / pi-ai 的思路：从 baseURL 推断 OpenAI 兼容层的思考格式，
 * 请求侧补厂商私有字段，回传侧保证 reasoning_content 不丢。
 * 用户在 extraBody 里已经写过的键一律不覆盖。
 */

export type ThinkingFormat = "openai" | "deepseek" | "zai" | "qwen" | "openrouter";

export interface OpenAICompatProfile {
  thinkingFormat: ThinkingFormat;
  /** DeepSeek 等：多轮 assistant 即使没思考也要带 reasoning_content（可空串） */
  requiresReasoningContentOnAssistantMessages: boolean;
}

export function detectOpenAICompat(baseURL: string): OpenAICompatProfile {
  const u = baseURL.toLowerCase();
  const isZai = u.includes("bigmodel.cn") || u.includes("api.z.ai");
  const isDeepSeek = u.includes("deepseek.com");
  // 只认通义官方兼容地址，避免任意带 compatible-mode 的中转被误标成 qwen
  const isQwen = u.includes("dashscope.aliyuncs.com");
  const isOpenRouter = u.includes("openrouter.ai");
  const thinkingFormat: ThinkingFormat = isDeepSeek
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
    requiresReasoningContentOnAssistantMessages: isDeepSeek,
  };
}

/** 模型名看起来会出思考链时，按格式补请求字段（已有的不改） */
export function applyThinkingRequest(
  body: Record<string, unknown>,
  profile: OpenAICompatProfile,
  model: string,
): void {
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

function modelLooksReasoning(model: string): boolean {
  return /reasoner|r1\b|thinking|glm-4\.[56]|glm-z1|\bo[1-4]\b|o3-|o4-/i.test(model);
}
