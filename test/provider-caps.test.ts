import { describe, expect, it } from "vitest";
import { buildProvider } from "../src/config";
import { run } from "../src/core/loop";
import { providerCaps, type Provider } from "../src/core/types";

/**
 * 能力声明收口：软件能力只实现一套，供给方按声明决定能驱动到什么程度（2026-12-18）。
 * 这里钉住三件事：各类型的声明、缺省推导、委托路径按声明转发图片。
 */

const fakeModel: Provider = {
  kind: "model",
  id: "t",
  adapter: { id: "t", chat: async () => ({ message: { role: "assistant", content: "" } }) },
};
const fakeAgent = (caps?: Provider["caps"]): Provider => ({
  kind: "agent",
  id: "t",
  backend: { id: "t", run: async () => ({ text: "" }) },
  ...(caps ? { caps } : {}),
});

describe("providerCaps 缺省推导", () => {
  it("裸模型：driven 且图片内联默认开，其余默认关", () => {
    expect(providerCaps(fakeModel)).toEqual({ driven: true, hostTools: false, ask: false, imagesInline: true, resume: false });
  });
  it("无声明的外部 Agent：全关（driven/hostTools/ask/图片/续接）", () => {
    expect(providerCaps(fakeAgent())).toEqual({ driven: false, hostTools: false, ask: false, imagesInline: false, resume: false });
  });
  it("显式声明全保留", () => {
    const c = providerCaps(fakeAgent({ hostTools: true, ask: true, imagesInline: true, resume: true }));
    expect(c).toEqual({ driven: false, hostTools: true, ask: true, imagesInline: true, resume: true });
  });
});

describe("buildProvider 按类型声明 caps", () => {
  it("OpenAI 兼容 / Anthropic：driven，图片内联", () => {
    const oc = providerCaps(buildProvider("oc", { type: "openai-compat", apiKey: "k", model: "m", baseURL: "https://x/v1" } as any));
    const an = providerCaps(buildProvider("an", { type: "anthropic", apiKey: "k", model: "m" } as any));
    for (const c of [oc, an]) {
      expect(c.driven).toBe(true);
      expect(c.imagesInline).toBe(true);
    }
  });
  it("Google / Antigravity（ACP）：可续接，但不接 hostTools/ask/图片内联", () => {
    for (const t of ["google", "google-antigravity"] as const) {
      const c = providerCaps(buildProvider("g", { type: t } as any));
      expect(c).toEqual({ driven: false, hostTools: false, ask: false, imagesInline: false, resume: true });
    }
  });
  it("CLI：全关（纯 prompt 新进程）", () => {
    const c = providerCaps(buildProvider("c", { type: "cli", command: "codex" } as any));
    expect(c).toEqual({ driven: false, hostTools: false, ask: false, imagesInline: false, resume: false });
  });
  it("Cursor SDK：全开", () => {
    const c = providerCaps(buildProvider("cur", { type: "cursor-sdk", apiKey: "k", model: "m" } as any));
    expect(c).toEqual({ driven: false, hostTools: true, ask: true, imagesInline: true, resume: true });
  });
});

describe("委托路径按 caps 转发图片", () => {
  const recorder = () => {
    const seen: any[] = [];
    return {
      seen,
      backend: {
        id: "rec",
        run: async (input: any) => {
          seen.push(input);
          return { text: "ok" };
        },
      },
    };
  };

  it("imagesInline=false：不内联传图，但 prompt 里仍列出路径（降级）", async () => {
    const { seen, backend } = recorder();
    const provider: Provider = { kind: "agent", id: "rec", backend: backend as any, caps: { resume: true } };
    const r = await run({
      provider,
      caps: providerCaps(provider),
      tools: [],
      system: "sys",
      input: "看图",
      images: ["C:/tmp/a.png"],
      root: "/tmp",
      signal: new AbortController().signal,
    });
    expect(r.reason).toBe("final");
    expect(seen[0].images).toBeUndefined();
    expect(seen[0].prompt).toContain("C:/tmp/a.png");
  });

  it("imagesInline=true：图片参数照常转发", async () => {
    const { seen, backend } = recorder();
    const provider: Provider = { kind: "agent", id: "rec", backend: backend as any, caps: { imagesInline: true, resume: true } };
    await run({
      provider,
      caps: providerCaps(provider),
      tools: [],
      system: "sys",
      input: "看图",
      images: ["C:/tmp/a.png"],
      root: "/tmp",
      signal: new AbortController().signal,
    });
    expect(seen[0].images).toEqual(["C:/tmp/a.png"]);
  });
});
