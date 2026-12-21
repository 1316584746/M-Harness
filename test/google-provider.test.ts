import { describe, expect, it, vi } from "vitest";
import { parseConfig, ProviderRegistry } from "../src/config";
import { google, GEMINI_ACP_MODELS } from "../src/models/google";
import { probeKey } from "../src/models/probe";
import { pingModel } from "../src/models/ping";
import * as cliCheck from "../src/models/cli-check";

describe("Google Gemini（ACP / gemini --acp）", () => {
  it("配置：google 是 agent 类 provider，不要求 API Key", () => {
    const cfg = parseConfig({ providers: { gem: { type: "google", model: "gemini-2.5-flash" } } });
    const reg = new ProviderRegistry(cfg);
    expect(reg.describe("gem")).toMatch(/Google Gemini ACP · gemini-2\.5-flash/);
    expect(reg.modelOf("gem")).toBe("gemini-2.5-flash");
    expect(reg.get("gem", "gemini-2.5-pro")).toMatchObject({ kind: "agent", id: "gem" });
    // 旧配置里有 apiKey 也不报错
    const withKey = new ProviderRegistry(parseConfig({ providers: { g2: { type: "google", apiKey: "k", model: "gemini-2.5-flash" } } }));
    expect(withKey.get("g2")).toMatchObject({ kind: "agent" });
  });

  it("配置 env 透传保留且 ${VAR} 在 parseConfig 时展开（走 API Key 登录的接法）", () => {
    process.env.MH_TEST_GEMINI_KEY = "sk-test";
    try {
      const cfg = parseConfig({ providers: { g: { type: "google", model: "gemini-2.5-flash", env: { GEMINI_API_KEY: "${MH_TEST_GEMINI_KEY}" } } } });
      expect((cfg.providers.g as { env?: Record<string, string> }).env).toEqual({ GEMINI_API_KEY: "sk-test" });
      expect(new ProviderRegistry(cfg).get("g")).toMatchObject({ kind: "agent" });
    } finally {
      delete process.env.MH_TEST_GEMINI_KEY;
    }
  });

  it("google() 返回 AgentBackend", () => {
    const b = google({ id: "g", model: "gemini-2.5-flash" });
    expect(b.id).toBe("g");
    expect(typeof b.run).toBe("function");
  });

  it("probeKey(google) 检测 CLI，返回兜底模型列表与免费/收费标记", async () => {
    vi.spyOn(cliCheck, "checkCliCommand").mockResolvedValue({ ok: true, detail: "gemini 1.0" });
    const p = await probeKey({ type: "google" });
    expect(p.ok).toBe(true);
    expect(p.models).toEqual([...GEMINI_ACP_MODELS]);
    expect(p.pricing?.["gemini-2.5-flash"] || p.pricing?.["gemini-3.8-flash"]).toBeTruthy();
    expect(p.user?.note).toMatch(/已找到 gemini/);

    vi.spyOn(cliCheck, "checkCliCommand").mockResolvedValue({ ok: false, error: "找不到命令 gemini" });
    const bad = await probeKey({ type: "google" });
    expect(bad.ok).toBe(false);
    expect(bad.error).toMatch(/gemini/);
  });

  it("pingModel(google) 只检测 CLI，不发网络请求", async () => {
    vi.spyOn(cliCheck, "checkCliCommand").mockResolvedValue({ ok: true, detail: "ok" });
    const t = await pingModel({ type: "google", model: "gemini-2.5-flash" });
    expect(t.ok).toBe(true);
    expect(t.type).toBe("google");
    expect(t.notes?.join("")).toMatch(/已检测/);
    // 没填 Key 时文案要同时给出终端登录和填 Key 两条路，不能只剩「去终端登录」
    expect(t.notes?.join("")).toMatch(/Login with Google/);
    expect(t.notes?.join("")).toMatch(/API Key/);
  });

  it("配了 API Key 时检测文案报「走 Key 登录」，不再报未验登录", async () => {
    vi.spyOn(cliCheck, "checkCliCommand").mockResolvedValue({ ok: true, detail: "gemini 1.0" });
    const p = await probeKey({ type: "google", apiKey: "sk-test" });
    expect(p.ok).toBe(true);
    expect(p.user?.note).toMatch(/已配置 API Key/);
    expect(p.user?.note).not.toMatch(/登录状态未验证/);
    const t = await pingModel({ type: "google", apiKey: "sk-test", model: "gemini-3.5-flash-lite" });
    expect(t.notes?.join("")).toMatch(/已配置 API Key/);
    expect(t.notes?.join("")).not.toMatch(/登录状态未验证/);
  });
});
