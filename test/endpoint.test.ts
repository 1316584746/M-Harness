import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildProvider } from "../src/config";
import { bodyError, cleanBase, detectProtocol, normalizeEndpoint } from "../src/models/endpoint";
import { pingModel } from "../src/models/ping";

describe("地址规整：按地址判断真正的协议", () => {
  it("选了 OpenAI 兼容却填了 …/anthropic：改成 anthropic，地址保持", () => {
    const n = normalizeEndpoint("openai-compat", "https://api.z.ai/api/anthropic");
    expect(n.type).toBe("anthropic");
    expect(n.baseURL).toBe("https://api.z.ai/api/anthropic");
    expect(n.notes.length).toBeGreaterThan(0);
  });

  it("anthropic 类型的地址不带结尾 /v1（适配器自己会补 /v1/messages）", () => {
    expect(normalizeEndpoint("anthropic", "https://x.com/anthropic/v1").baseURL).toBe("https://x.com/anthropic");
    expect(normalizeEndpoint("anthropic", "https://x.com/anthropic/v1/messages").baseURL).toBe("https://x.com/anthropic");
    expect(normalizeEndpoint("anthropic", "").baseURL).toBe("");
  });

  it("选了 Anthropic 却填了各家的 OpenAI 兼容地址：改成 openai-compat", () => {
    expect(normalizeEndpoint("anthropic", "https://open.bigmodel.cn/api/paas/v4").type).toBe("openai-compat");
    expect(normalizeEndpoint("anthropic", "https://dashscope.aliyuncs.com/compatible-mode/v1").type).toBe("openai-compat");
  });

  it("粘贴了完整接口地址：去掉多余路径和结尾斜杠", () => {
    expect(cleanBase("https://api.deepseek.com/chat/completions")).toBe("https://api.deepseek.com");
    expect(cleanBase("https://api.openai.com/v1/chat/completions/")).toBe("https://api.openai.com/v1");
    expect(cleanBase("https://api.openai.com/v1/models")).toBe("https://api.openai.com/v1");
    expect(cleanBase("https://api.x.com/v1?foo=1")).toBe("https://api.x.com/v1");
  });

  it("没有明显特征的地址保持用户选的类型，不乱改", () => {
    expect(detectProtocol("https://api.deepseek.com")).toBeUndefined();
    expect(normalizeEndpoint("openai-compat", "https://api.deepseek.com/v1")).toMatchObject({ type: "openai-compat", baseURL: "https://api.deepseek.com/v1", notes: [] });
    expect(normalizeEndpoint("anthropic", "https://relay.example.com")).toMatchObject({ type: "anthropic", baseURL: "https://relay.example.com" });
    expect(normalizeEndpoint("anthropic", "https://api.anthropic.com").notes).toEqual([]);
  });

  it("OpenCode Inference 网关改成 Zen（与 Flowship 一致）；已是 Zen/Go 不动", () => {
    const n = normalizeEndpoint("openai-compat", "https://opencode.ai/inference/openai/v1");
    expect(n.baseURL).toBe("https://opencode.ai/zen/v1");
    expect(n.notes.some(x => /Zen|Inference/i.test(x))).toBe(true);
    expect(normalizeEndpoint("openai-compat", "https://opencode.ai/zen/v1").baseURL).toBe("https://opencode.ai/zen/v1");
    expect(normalizeEndpoint("openai-compat", "https://opencode.ai/zen/go/v1").baseURL).toBe("https://opencode.ai/zen/go/v1");
  });

  it("OpenCode Go 地址不能被改回按量 Zen（否则订了 Go 也报 402 余额不足）", () => {
    for (const raw of [
      "https://opencode.ai/inference/go/openai/v1",
      "https://opencode.ai/inference/go/openai/v1/chat/completions",
      "https://opencode.ai/inference/go/v1",
      "https://opencode.ai/zen/go",
    ]) {
      expect(normalizeEndpoint("openai-compat", raw).baseURL).toBe("https://opencode.ai/zen/go/v1");
    }
    expect(normalizeEndpoint("openai-compat", "https://opencode.ai/zen").baseURL).toBe("https://opencode.ai/zen/v1");
    // Anthropic 兼容地址保留协议路径（Go / 按量各一条）
    const a = normalizeEndpoint("anthropic", "https://opencode.ai/inference/go/anthropic/v1/messages");
    expect(a.type).toBe("anthropic");
    expect(a.baseURL).toBe("https://opencode.ai/inference/go/anthropic");
    expect(normalizeEndpoint("anthropic", "https://opencode.ai/inference/anthropic/v1").baseURL).toBe("https://opencode.ai/inference/anthropic");
  });

  it("OpenCode 请求头：Go / Zen 都带 x-opencode-session 和客户端 UA，其它厂商不带", async () => {
    const { isOpenCodeGo, opencodeHeaders, newOpenCodeSession } = await import("../src/models/endpoint");
    expect(isOpenCodeGo("https://opencode.ai/zen/go/v1")).toBe(true);
    expect(isOpenCodeGo("https://opencode.ai/inference/go/openai/v1")).toBe(true);
    expect(isOpenCodeGo("https://opencode.ai/zen/v1")).toBe(false);
    expect(opencodeHeaders("https://opencode.ai/zen/go/v1", "ses_1")).toEqual({ "x-opencode-session": "ses_1", "user-agent": "M-Harness" });
    expect(opencodeHeaders("https://api.deepseek.com", "ses_1")).toEqual({});
    expect(newOpenCodeSession()).toMatch(/^ses_mh_[a-z0-9]+$/i);
  });
});

describe("429 文案", () => {
  it("OpenCode 免费额度提示 Zen / Go 地址", async () => {
    const { explainModelError } = await import("../src/models/endpoint");
    expect(explainModelError(429, "Free usage limit reached. subscribe to OpenCode Go", "u")).toMatch(/zen\/v1/);
  });
  it("OpenCode Go 套餐额度用完：说清是 Go 额度，不当作余额不足", async () => {
    const { explainModelError } = await import("../src/models/endpoint");
    const m = explainModelError(429, '{"error":{"type":"GoUsageLimitError","message":"OpenCode Go usage limit reached (weekly, resets in 3d 17h). To keep going now, turn on Use balance"}}', "u");
    expect(m).toContain("Go 套餐额度");
    expect(m).toContain("weekly");
  });
});

describe("402 文案", () => {
  it("OpenCode：余额为 0 且打到按量地址：提示改 Go 地址或用余额", async () => {
    const { explainModelError } = await import("../src/models/endpoint");
    const m = explainModelError(402, "This model is from OpenCode API, which is billed from your balance, not your Go subscription. Your balance is empty. Switch to an OpenCode Go model, or add balance", "https://opencode.ai/zen/v1/chat/completions");
    expect(m).toContain("zen/go/v1");
    expect(m).toContain("充值余额");
    expect(m).not.toContain("API Key 无效");
  });
  it("OpenCode：缺少 x-opencode-session 的 400 给出明确提示", async () => {
    const { explainModelError } = await import("../src/models/endpoint");
    const m = explainModelError(400, '{"type":"error","error":{"type":"MissingSessionID","message":"Request is missing x-opencode-session"}}', "u");
    expect(m).toContain("x-opencode-session");
  });
});

describe("HTTP 200 但正文是错误（智谱等）", () => {
  it("识别出正文里的真实原因", () => {
    const m = bodyError({ code: 500, msg: "404 NOT_FOUND", success: false }, "https://x/chat/completions");
    expect(m).toContain("404");
    expect(m).toContain("https://x/chat/completions");
    expect(bodyError({ error: { message: "bad key", code: 401 } }, "u")).toContain("401");
    expect(bodyError({ code: 1113, msg: "余额不足", success: false }, "u")).toContain("余额不足");
  });
  it("正常响应不误报", () => {
    expect(bodyError({ choices: [{ message: { content: "hi" } }] }, "u")).toBeUndefined();
    expect(bodyError({ content: [{ type: "text", text: "hi" }], code: 0 }, "u")).toBeUndefined();
  });
});

describe("运行时：类型和地址对不上也能用", () => {
  const hits: string[] = [];
  let srv: http.Server;
  let base = "";
  beforeAll(async () => {
    srv = http.createServer((req, res) => {
      hits.push(`${req.method} ${req.url} auth=${req.headers.authorization ? "bearer" : ""} key=${req.headers["x-api-key"] ? "x" : ""}`);
      let body = "";
      req.on("data", d => (body += d));
      req.on("end", () => {
        res.setHeader("content-type", "application/json");
        if (req.url === "/zhipu/anthropic/v1/messages") return res.end(JSON.stringify({ content: [{ type: "text", text: "你好" }], usage: { input_tokens: 1, output_tokens: 1 } }));
        if (req.url === "/ok/v1/chat/completions") return res.end(JSON.stringify({ choices: [{ message: { content: "hello" } }] }));
        // 智谱式：地址不对时 HTTP 200 + 业务错误
        res.end(JSON.stringify({ code: 500, msg: "404 NOT_FOUND", success: false }));
      });
    });
    await new Promise<void>(r => srv.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  });
  afterAll(() => srv.close());

  const ask = (p: ReturnType<typeof buildProvider>) => (p.kind === "model" ? p.adapter.chat([{ role: "user", content: "hi" }], [], new AbortController().signal) : Promise.reject(new Error("not model")));

  it("类型是 openai-compat 但地址是 …/anthropic：自动走 Anthropic 协议，不再 404", async () => {
    hits.length = 0;
    const r = await ask(buildProvider("智谱", { type: "openai-compat", baseURL: `${base}/zhipu/anthropic`, apiKey: "k", model: "glm" } as any));
    expect(r.message.content).toBe("你好");
    expect(hits).toEqual(["POST /zhipu/anthropic/v1/messages auth=bearer key=x"]);
  });

  it("类型对的 OpenAI 兼容地址照常工作，粘贴了 /chat/completions 也行", async () => {
    const r1 = await ask(buildProvider("a", { type: "openai-compat", baseURL: `${base}/ok/v1`, apiKey: "k", model: "m" } as any));
    expect(r1.message.content).toBe("hello");
    const r2 = await ask(buildProvider("b", { type: "openai-compat", baseURL: `${base}/ok/v1/chat/completions`, apiKey: "k", model: "m" } as any));
    expect(r2.message.content).toBe("hello");
  });

  it("地址确实不对：报出能看懂的原因（带请求地址），而不是「响应缺少 choices」", async () => {
    hits.length = 0;
    await expect(ask(buildProvider("c", { type: "openai-compat", baseURL: `${base}/wrong`, apiKey: "k", model: "m" } as any))).rejects.toThrow(/404.*\/wrong\/chat\/completions|请求地址不存在/);
    expect(hits.length).toBe(1); // 这类错误不重试
  });

  it("测试调用：对的地址通过，错的地址给出原因", async () => {
    const ok = await pingModel({ type: "openai-compat", baseURL: `${base}/zhipu/anthropic`, apiKey: "k", model: "glm" });
    expect(ok).toMatchObject({ ok: true, type: "anthropic" });
    const bad = await pingModel({ type: "openai-compat", baseURL: `${base}/wrong`, apiKey: "k", model: "m" });
    expect(bad.ok).toBe(false);
    expect(bad.error).toMatch(/404/);
    expect((await pingModel({ type: "anthropic", apiKey: "", model: "m" })).error).toContain("API Key");
  });
});
