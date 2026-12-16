import { afterEach, describe, expect, it, vi } from "vitest";
import { openaiCompat } from "../src/models/openai-compat";
import { parseConfig, ProviderRegistry } from "../src/config";
import { pingModel } from "../src/models/ping";

/** 拦住 fetch：返回一个非流式 JSON（chat 首次会走 stream；这里只关心发出去的请求体） */
function stubFetch(resp: unknown = { choices: [{ message: { content: "ok" } }] }) {
  const f = vi.fn(async () => new Response(JSON.stringify(resp), { status: 200 }));
  vi.stubGlobal("fetch", f);
  return f;
}
const sentBody = (f: any, i = 0) => JSON.parse(String(f.mock.calls[i][1].body));

afterEach(() => vi.unstubAllGlobals());

describe("OpenAI 兼容的 Thinking（思考强度）→ reasoning_effort", () => {
  it("选了档位就带 reasoning_effort；不选就不带（模型默认）", async () => {
    let f = stubFetch();
    const m = openaiCompat({ id: "o", baseURL: "https://opencode.ai/zen/v1", apiKey: "k", model: "deepseek-v4.1-flash", effort: "max" });
    await m.chat([{ role: "user", content: "hi" }], [], new AbortController().signal).catch(() => {});
    expect(sentBody(f).reasoning_effort).toBe("max");

    f = stubFetch();
    const m2 = openaiCompat({ id: "o", baseURL: "https://opencode.ai/zen/v1", apiKey: "k", model: "deepseek-v4.1-flash" });
    await m2.chat([{ role: "user", content: "hi" }], [], new AbortController().signal).catch(() => {});
    expect(sentBody(f).reasoning_effort).toBeUndefined();
  });

  it("extraBody 里自己写了 reasoning_effort 时以 extraBody 为准（不被设置覆盖）", async () => {
    const f = stubFetch();
    const m = openaiCompat({ id: "o", baseURL: "https://x/v1", apiKey: "k", model: "m", effort: "low", extraBody: { reasoning_effort: "high" } });
    await m.chat([{ role: "user", content: "hi" }], [], new AbortController().signal).catch(() => {});
    expect(sentBody(f).reasoning_effort).toBe("high");
  });

  it("配置里能写 effort（low / medium / high / max），buildProvider 会带到请求里；测试调用也带", async () => {
    const cfg = parseConfig({
      providers: { zen: { type: "openai-compat", baseURL: "https://opencode.ai/zen/v1", apiKey: "k", model: "deepseek-v4.1-flash", effort: "max" } },
    });
    expect((cfg.providers.zen as { effort?: string }).effort).toBe("max");
    expect(() => parseConfig({ providers: { zen: { type: "openai-compat", baseURL: "https://x/v1", apiKey: "k", model: "m", effort: "bogus" } } })).toThrow();

    const f = stubFetch();
    await pingModel({ type: "openai-compat", baseURL: "https://opencode.ai/zen/v1", apiKey: "k", model: "deepseek-v4.1-flash", effort: "high" });
    expect(sentBody(f).reasoning_effort).toBe("high");
  });

  it("对话级思考强度覆盖：只对本次生效，不污染全局配置，缓存不串键", async () => {
    const cfg = parseConfig({ providers: { zen: { type: "openai-compat", baseURL: "https://opencode.ai/zen/v1", apiKey: "k", model: "deepseek-v4.1-flash", effort: "max" } } });
    const reg = new ProviderRegistry(cfg);
    const send = async (model?: string, effort?: string) => {
      const f = stubFetch();
      const p = reg.get("zen", model, effort);
      if (p.kind !== "model") throw new Error("应当解析成模型类 provider");
      await p.adapter.chat([{ role: "user", content: "hi" }], [], new AbortController().signal).catch(() => {});
      return sentBody(f);
    };
    expect((await send()).reasoning_effort).toBe("max"); // 不传 = 用配置里的默认
    expect((await send(undefined, "low")).reasoning_effort).toBe("low"); // 对话里选了「快」
    expect(await send("other-model", "high")).toMatchObject({ model: "other-model", reasoning_effort: "high" }); // 模型和思考一起覆盖
    expect((await send()).reasoning_effort).toBe("max"); // 缓存键区分开了：默认还是配置里的 max
    expect((cfg.providers.zen as { effort?: string }).effort).toBe("max"); // 全局配置没被改
  });
});
