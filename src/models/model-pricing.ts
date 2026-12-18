/**
 * 模型「免费 / 收费」标记：给设置页和对话框的模型列表在名字后面挂一个小标签。
 *
 * - Google（Gemini / Antigravity Agent）：按官方定价页的 Free Tier 列——「Free of charge」的算免费，
 *   其余（「Not available」以及官方没给免费额度的模型）算收费。
 *   来源：https://ai.google.dev/gemini-api/docs/pricing（2026-12 抓取）
 * - 其它提供方：只有模型 id 里明确带 free 的才算免费（如 OpenCode Zen 的 *-free），其余不瞎标。
 */
export type ModelPriceTag = "free" | "paid";

export const PRICE_TAG_LABEL: Record<ModelPriceTag, string> = { free: "免费", paid: "收费" };

/** Google 官方定价页里 Free Tier 为「Free of charge」的模型 */
export const GOOGLE_FREE_MODELS = new Set<string>([
  // Gemini 4
  "gemini-4-hydrogen",
  "gemini-4-live",
  "gemini-4-live-translate",
  // Gemini 3.x
  "gemini-3.8-flash",
  "gemini-3.6-flash",
  "gemini-3.5-flash-lite",
  "gemini-3.5-live-translate-preview",
  "gemini-3.5-transcribe",
  "gemini-3.5-transcribe-live",
  "gemini-3.8-live",
  "gemini-3.8-flash-tts",
  "gemini-3.8-flash-lite-tts",
  "gemini-3.1-flash-lite",
  "gemini-3.1-flash-tts-preview",
  "gemini-3-flash-preview",
  // Gemini 2.5 / 其它
  "gemini-2.5-flash-lite",
  "gemini-2.5-flash-native-audio",
  "gemini-2.5-flash-preview-tts",
  "gemini-live-1",
  "gemini-live-duplex-1",
  "gemini-transcribe-1",
  "gemini-transcribe-live-1",
  "gemini-decision",
  "gemini-decision-2",
  "gemini-embedding",
  "gemini-embedding-2",
  "gemini-robotics-er-2",
  "gemini-robotics-er-2-streaming",
  "gemma-4",
]);

const isGoogleType = (type?: string) => type === "google" || type === "google-antigravity";

/** 模型 id 里明确带 free 的（`-free` / `:free` / `_free` 等） */
export function hasFreeSuffix(model: string): boolean {
  return /(^|[-_.:])free($|[-_.:])/i.test(model);
}

/** 单个模型的收费标记；拿不准（非 Google 又没标 free）返回 undefined，不显示标签 */
export function modelPriceTag(type: string | undefined, model: string): ModelPriceTag | undefined {
  const id = (model ?? "").trim();
  if (!id) return undefined;
  if (isGoogleType(type)) return GOOGLE_FREE_MODELS.has(id) ? "free" : "paid";
  return hasFreeSuffix(id) ? "free" : undefined;
}

/** 给模型列表批量算出 id → 标记，交给前端渲染小标签 */
export function pricingForModels(type: string | undefined, models: string[]): Record<string, ModelPriceTag> {
  const out: Record<string, ModelPriceTag> = {};
  for (const m of models ?? []) {
    const t = modelPriceTag(type, m);
    if (t) out[m] = t;
  }
  return out;
}

/** 模型名后面的标签文案（如「免费」「收费」）；未知返回空串 */
export function modelPriceTagLabel(type: string | undefined, model: string): string {
  const t = modelPriceTag(type, model);
  return t ? PRICE_TAG_LABEL[t] : "";
}
