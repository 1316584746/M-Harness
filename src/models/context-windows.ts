/**
 * 已知模型的大致上下文窗口（token）。只收有把握的官方数值：查不到的模型返回 undefined，
 * 调用方回退到配置里的 limits.contextTokens（默认 48000）——宁可按旧预算跑，也不能猜大了把请求打爆。
 * 顺序有讲究：先具体后笼统（如 gpt-4.1 在 gpt-4 之前、claude 的 1m 版本在 Muse 通配之前）。
 */
const TABLE: Array<[RegExp, number]> = [
  [/1m/, 1_000_000],
  [/gemini/, 1_000_000],
  [/gpt-4\.1/, 1_000_000],
  [/gpt-5/, 400_000],
  [/grok/, 256_000],
  [/doubao/, 256_000],
  [/claude/, 200_000],
  [/glm-5/, 200_000],
  [/^(o1|o3|o4)/, 200_000],
  [/gpt-4/, 128_000],
  [/deepseek/, 128_000],
  [/glm/, 128_000],
  [/qwen/, 128_000],
  [/kimi|moonshot/, 128_000],
  [/llama-4/, 1_000_000],
  [/llama/, 128_000],
  [/mistral|mixtral|codestral|ministral/, 128_000],
  [/ernie/, 128_000],
  [/command-r/, 128_000],
  [/gpt-3/, 16_384],
];

/** 模型名 → 上下文窗口（token）；认不出来返回 undefined。认法：小写、去掉服务商前缀（openrouter 的 anthropic/xxx）。 */
export function contextWindowFor(model: string | undefined): number | undefined {
  if (!model) return undefined;
  const name = model.toLowerCase().split("/").at(-1)!.trim();
  for (const [re, win] of TABLE) if (re.test(name)) return win;
  return undefined;
}
