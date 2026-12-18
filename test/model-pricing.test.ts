import { describe, expect, it } from "vitest";
import { GOOGLE_FREE_MODELS, modelPriceTag, modelPriceTagLabel, pricingForModels } from "../src/models/model-pricing";

describe("模型免费 / 收费标记", () => {
  it("Google Gemini：按官方定价页 Free Tier 标记（免费 / 其余收费）", () => {
    expect(modelPriceTag("google", "gemini-3.8-flash")).toBe("free");
    expect(modelPriceTag("google", "gemini-3.6-flash")).toBe("free");
    expect(modelPriceTag("google", "gemini-3.5-flash-lite")).toBe("free");
    expect(modelPriceTag("google", "gemini-3.1-flash-lite")).toBe("free");
    expect(modelPriceTag("google", "gemini-4-carbon")).toBe("paid");
    expect(modelPriceTag("google", "gemini-4-neon")).toBe("paid");
    expect(modelPriceTag("google", "gemini-3.1-pro-preview")).toBe("paid");
    // 官方定价页没给免费额度的新模型默认按收费
    expect(modelPriceTag("google", "gemini-9-unknown")).toBe("paid");
    expect(modelPriceTagLabel("google", "gemini-3.8-flash")).toBe("免费");
    expect(modelPriceTagLabel("google", "gemini-4-carbon")).toBe("收费");
  });

  it("Google Antigravity：按底层模型的 Free Tier 标记", () => {
    expect(modelPriceTag("google-antigravity", "gemini-4-hydrogen")).toBe("free");
    expect(modelPriceTag("google-antigravity", "gemini-3.8-flash")).toBe("free");
    expect(modelPriceTag("google-antigravity", "gemini-3.6-flash")).toBe("free");
    expect(modelPriceTag("google-antigravity", "gemini-3.5-flash-lite")).toBe("free");
    expect(modelPriceTag("google-antigravity", "gemini-4-carbon")).toBe("paid");
    expect(modelPriceTag("google-antigravity", "gemini-4-neon")).toBe("paid");
  });

  it("其它提供方：只有模型名里明确带 free 的才标免费，其余不瞎标", () => {
    expect(modelPriceTag("openai-compat", "deepseek-v4-flash-free")).toBe("free");
    expect(modelPriceTag("openai-compat", "gemma-3:free")).toBe("free");
    expect(modelPriceTag("openai-compat", "gpt-5")).toBeUndefined();
    expect(modelPriceTag("anthropic", "claude-sonnet-4-5")).toBeUndefined();
    expect(modelPriceTagLabel("openai-compat", "gpt-5")).toBe("");
  });

  it("pricingForModels 批量算，跳过没标记的", () => {
    expect(pricingForModels("google", ["gemini-3.8-flash", "gemini-4-carbon"])).toEqual({ "gemini-3.8-flash": "free", "gemini-4-carbon": "paid" });
    expect(pricingForModels("openai-compat", ["deepseek-v4-flash-free", "gpt-5"])).toEqual({ "deepseek-v4-flash-free": "free" });
    expect(GOOGLE_FREE_MODELS.has("gemini-4-hydrogen")).toBe(true);
  });
});
