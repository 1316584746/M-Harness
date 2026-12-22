import { describe, expect, it, vi } from "vitest";
import { parseConfig, ProviderRegistry } from "../src/config";
import { CLI_PRESETS } from "../src/models/cli-agent";
import { ANTIGRAVITY_MODELS, DEFAULT_ANTIGRAVITY_MODEL, googleAntigravity } from "../src/models/google-antigravity";
import { pingModel } from "../src/models/ping";
import { probeKey } from "../src/models/probe";
import * as cliCheck from "../src/models/cli-check";

describe("Google Antigravity（ACP / agy acp）", () => {
  it("配置：google-antigravity 是 agent 类，model 默认 gemini-4-hydrogen，不要求 API Key", () => {
    const cfg = parseConfig({ providers: { ag: { type: "google-antigravity" } } });
    const reg = new ProviderRegistry(cfg);
    expect(reg.describe("ag")).toMatch(/Google Antigravity ACP · gemini-4-hydrogen/);
    expect(reg.modelOf("ag")).toBe("gemini-4-hydrogen");
    expect(reg.get("ag")).toMatchObject({ kind: "agent", id: "ag" });
    expect(reg.get("ag", "gemini-4-carbon")).toMatchObject({ kind: "agent", id: "ag" });
    const withKey = new ProviderRegistry(parseConfig({ providers: { ag2: { type: "google-antigravity", apiKey: "k" } } }));
    expect(withKey.get("ag2")).toMatchObject({ kind: "agent" });
  });

  it("googleAntigravity() 返回 AgentBackend；可带 --agent", () => {
    const b = googleAntigravity({ id: "ag", model: DEFAULT_ANTIGRAVITY_MODEL, agent: "my-agent" });
    expect(b.id).toBe("ag");
    expect(typeof b.run).toBe("function");
  });

  it("Antigravity CLI 预设（无头 agy -p）仍保留", () => {
    expect(CLI_PRESETS.antigravity).toMatchObject({ command: "agy", args: ["-p", "{prompt}"], promptVia: "arg" });
    const cfg = parseConfig({ providers: { agcli: { type: "cli", preset: "antigravity" } } });
    const reg = new ProviderRegistry(cfg);
    expect(reg.describe("agcli")).toContain("CLI Agent · antigravity");
    expect(reg.get("agcli")).toMatchObject({ kind: "agent", id: "agcli" });
  });

  it("probeKey(google-antigravity) 检测 agy，模型列表是固定 6 个并带免费/收费标记", async () => {
    vi.spyOn(cliCheck, "checkCliCommand").mockResolvedValue({ ok: true, detail: "agy 0.1" });
    vi.spyOn(cliCheck, "checkAgyLogin").mockResolvedValue(false);
    const p = await probeKey({ type: "google-antigravity" });
    expect(p.ok).toBe(true);
    // 未确认登录时，说明里要给出具体的登录命令，不能只说「在终端登录」
    expect(p.user?.note).toMatch(/agy login/);
    expect(p.loggedIn).toBe(false);
    vi.spyOn(cliCheck, "checkAgyLogin").mockResolvedValue(true);
    const logged = await probeKey({ type: "google-antigravity" });
    expect(logged.user?.note).toMatch(/已登录/);
    expect(logged.loggedIn).toBe(true);
    expect(p.models).toEqual([...ANTIGRAVITY_MODELS]);
    expect(p.models).not.toContain("gemini-2.5-pro");
    expect(p.pricing).toMatchObject({
      "gemini-4-hydrogen": "free",
      "gemini-4-carbon": "paid",
      "gemini-4-neon": "paid",
      "gemini-3.8-flash": "free",
    });

    const t = await pingModel({ type: "google-antigravity", model: "gemini-4-hydrogen" });
    expect(t.ok).toBe(true);
    expect(t.type).toBe("google-antigravity");
    expect(t.notes?.join("")).toMatch(/agy/);

    vi.spyOn(cliCheck, "checkCliCommand").mockResolvedValue({ ok: false, error: "找不到命令 agy" });
    const bad = await pingModel({ type: "google-antigravity" });
    expect(bad.ok).toBe(false);
  });
});
