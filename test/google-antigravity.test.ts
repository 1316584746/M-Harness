import { afterEach, describe, expect, it, vi } from "vitest";
import { parseConfig, ProviderRegistry } from "../src/config";
import { CLI_PRESETS } from "../src/models/cli-agent";
import { antigravityUsage, googleAntigravity, textFromAntigravitySteps, type GoogleAntigravityClientLike } from "../src/models/google-antigravity";
import { pingModel } from "../src/models/ping";
import { probeKey } from "../src/models/probe";

const usage = { total_input_tokens: 10, total_output_tokens: 5, total_thought_tokens: 2, total_tokens: 17, total_cached_tokens: 3 };

function streamClient(events: any[], full: any = { id: "int_1", environment_id: "env_1", status: "completed", output_text: "你好" }) {
  let createArgs: any[] | undefined;
  const client: GoogleAntigravityClientLike = {
    interactions: {
      create: vi.fn(async (...args: any[]) => {
        createArgs = args;
        async function* gen() {
          for (const e of events) yield e;
        }
        return gen();
      }),
      get: vi.fn(async () => full),
    },
  };
  return { client, createArgs: () => createArgs };
}

describe("Google Antigravity 托管 Agent（@google/genai Interactions API）", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("配置：google-antigravity 是 agent 类 provider，model 默认 gemini-4-hydrogen，缺 Key 报错", () => {
    const cfg = parseConfig({ providers: { ag: { type: "google-antigravity", apiKey: "k" } } });
    const reg = new ProviderRegistry(cfg);
    expect(reg.describe("ag")).toContain("Google Antigravity · gemini-4-hydrogen");
    expect(reg.modelOf("ag")).toBe("gemini-4-hydrogen");
    expect(reg.get("ag")).toMatchObject({ kind: "agent", id: "ag" });
    expect(reg.get("ag", "gemini-4-carbon")).toMatchObject({ kind: "agent", id: "ag" });
    const noKey = new ProviderRegistry(parseConfig({ providers: { ag: { type: "google-antigravity" } } }));
    expect(() => noKey.get("ag")).toThrow(/缺少 apiKey/);
  });

  it("流式运行：请求带 agent / input / environment=remote / agent_config；收集文本、思考、工具进度与 usage；补取 environment_id", async () => {
    const { client, createArgs } = streamClient([
      { event_type: "interaction.created", interaction: { id: "int_1" } },
      { event_type: "step.start", step: { type: "code_execution_call" } },
      { event_type: "step.delta", delta: { type: "thought_summary", content: { text: "先看看文件" } } },
      { event_type: "step.delta", delta: { type: "text", text: "你好" } },
      { event_type: "interaction.completed", interaction: { id: "int_1", status: "completed", usage } },
    ]);
    const progress: Array<[string, string]> = [];
    const r = await googleAntigravity({ id: "ag", apiKey: "k", model: "gemini-4-carbon", maxTotalTokens: 50000, client }).run({
      prompt: "帮我算一下 1+1",
      cwd: "/tmp",
      signal: new AbortController().signal,
      onProgress: (line, kind) => progress.push([line, kind ?? ""]),
    });
    const [params, opts] = createArgs()!;
    expect(params).toMatchObject({
      agent: "antigravity-preview-09-2026",
      input: "帮我算一下 1+1",
      environment: "remote",
      agent_config: { type: "antigravity", model: "gemini-4-carbon", max_total_tokens: "50000" },
      stream: true,
    });
    expect(params.previous_interaction_id).toBeUndefined();
    expect(opts).toMatchObject({ signal: expect.any(AbortSignal) });
    expect(r.text).toBe("你好");
    expect(r.usage).toEqual({ input: 10, output: 7, total: 17, cached: 3 });
    expect(progress.map(p => p[1])).toEqual(["status", "tool", "thinking", "text"]);
    expect(client.interactions.get).toHaveBeenCalledWith("int_1", null, expect.any(Object));
  });

  it("同一 sessionKey 续接上一次的 interaction 与云端沙箱；freshSession 开新沙箱", async () => {
    const { client, createArgs } = streamClient([
      { event_type: "step.delta", delta: { type: "text", text: "好的" } },
      { event_type: "interaction.completed", interaction: { id: "int_1", status: "completed" } },
    ]);
    const backend = googleAntigravity({ id: "ag", apiKey: "k", client });
    const first = await backend.run({ prompt: "第一轮", sessionKey: "chat-1", cwd: "/tmp", signal: new AbortController().signal });
    expect(first.text).toBe("好的");
    expect(createArgs()![0]).toMatchObject({ environment: "remote", input: "第一轮" });

    const second = await backend.run({
      prompt: "【系统要求】很长的完整提示…",
      resumePrompt: "【当前任务】\n第二轮",
      sessionKey: "chat-1",
      cwd: "/tmp",
      signal: new AbortController().signal,
    });
    expect(second.text).toBe("好的");
    expect(createArgs()![0]).toMatchObject({ environment: "env_1", input: "【当前任务】\n第二轮", previous_interaction_id: "int_1" });

    await backend.run({ prompt: "新话题", resumePrompt: "【当前任务】\n新话题", sessionKey: "chat-1", freshSession: true, cwd: "/tmp", signal: new AbortController().signal });
    const fresh = createArgs()![0];
    expect(fresh.environment).toBe("remote");
    expect(fresh.previous_interaction_id).toBeUndefined();
    expect(fresh.input).toBe("新话题");
  });

  it("非流式响应 / 出错：都能正确返回或翻成人话", async () => {
    const plain: GoogleAntigravityClientLike = {
      interactions: {
        create: async () => ({
          id: "int_9",
          environment_id: "env_9",
          status: "completed",
          output_text: "沙箱结果",
          usage,
          steps: [{ type: "model_output", content: [{ type: "text", text: "沙箱结果" }] }],
        }),
      },
    };
    const ok = await googleAntigravity({ id: "ag", apiKey: "k", client: plain }).run({ prompt: "hi", cwd: "/tmp", signal: new AbortController().signal });
    expect(ok.text).toBe("沙箱结果");
    expect(ok.usage).toEqual({ input: 10, output: 7, total: 17, cached: 3 });

    const bad: GoogleAntigravityClientLike = {
      interactions: {
        create: async () => {
          throw Object.assign(new Error("Permission denied: antigravity preview is not enabled for this project"), { status: 403 });
        },
      },
    };
    await expect(googleAntigravity({ id: "ag", apiKey: "k", client: bad }).run({ prompt: "hi", cwd: "/tmp", signal: new AbortController().signal })).rejects.toThrow(
      /API Key 无效或没有权限|没有开通 Antigravity/,
    );

    const failed: GoogleAntigravityClientLike = {
      interactions: {
        create: async () => ({ id: "int_x", status: "failed", errors: [{ message: "沙箱启动失败" }] }),
      },
    };
    await expect(googleAntigravity({ id: "ag", apiKey: "k", client: failed }).run({ prompt: "hi", cwd: "/tmp", signal: new AbortController().signal })).rejects.toThrow(/沙箱启动失败/);
  });

  it("步骤兜底取文本 / usage 换算", () => {
    expect(textFromAntigravitySteps([{ type: "model_output", content: [{ type: "text", text: "旧" }] }, { type: "tool" }, { type: "model_output", content: [{ type: "text", text: "新" }] }])).toBe("新");
    expect(textFromAntigravitySteps([])).toBe("");
    expect(antigravityUsage(null)).toBeUndefined();
    expect(antigravityUsage({ total_input_tokens: 2, total_output_tokens: 1 })).toEqual({ input: 2, output: 1, total: 3 });
  });

  it("Antigravity CLI 预设：用本机 agy -p 无头模式", () => {
    expect(CLI_PRESETS.antigravity).toMatchObject({ command: "agy", args: ["-p", "{prompt}"], promptVia: "arg" });
    const cfg = parseConfig({ providers: { agcli: { type: "cli", preset: "antigravity" } } });
    const reg = new ProviderRegistry(cfg);
    expect(reg.describe("agcli")).toContain("CLI Agent · antigravity");
    expect(reg.get("agcli")).toMatchObject({ kind: "agent", id: "agcli" });
  });

  it("probeKey(google-antigravity) 与 pingModel(google-antigravity) 用 Gemini 模型列表校验 Key（不跑云端 agent）", async () => {
    const called: string[] = [];
    vi.stubGlobal("fetch", async (url: any) => {
      called.push(String(url));
      return new Response(
        JSON.stringify({
          models: [
            { name: "models/gemini-4-hydrogen", displayName: "Gemini 4 Hydrogen", supportedGenerationMethods: ["generateContent"] },
            { name: "models/gemini-4-carbon", supportedGenerationMethods: ["generateContent"] },
          ],
        }),
        { status: 200 },
      );
    });
    const p = await probeKey({ type: "google-antigravity", apiKey: "k-test" });
    expect(p.ok).toBe(true);
    expect(p.models).toEqual(["gemini-4-carbon", "gemini-4-hydrogen"]);
    expect(called[0]).toBe("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000");

    const t = await pingModel({ type: "google-antigravity", apiKey: "k-test", model: "gemini-4-hydrogen" });
    expect(t.ok).toBe(true);
    expect(t.type).toBe("google-antigravity");
    expect(t.notes?.join("")).toMatch(/Key 校验通过/);

    vi.stubGlobal("fetch", async () => new Response("{}", { status: 401 }));
    const bad = await pingModel({ type: "google-antigravity", apiKey: "k-test" });
    expect(bad.ok).toBe(false);
  });
});
