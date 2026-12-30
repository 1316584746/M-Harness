import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { run } from "../src/core/loop";
import { MAX_RETRIES, RetryExhaustedError, isRetryableRunError, retriesUsedOf, withRetry } from "../src/core/retry";
import { providerCaps, type AgentBackend, type HarnessEvent, type ModelAdapter, type ModelReply, type Provider } from "../src/core/types";
import { explainRunError } from "../desktop/renderer/src/lib/runError";
import { parseConfig } from "../src/config";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "harness-retry-"));
const say = (content: string): ModelReply => ({ message: { role: "assistant", content } });
const NO_WAIT = [0, 0, 0];

describe("isRetryableRunError：只有连接 / 服务端临时问题值得重试", () => {
  it("网络、断线、5xx、单次超时、流中断算可重试", () => {
    for (const s of [
      "fetch failed",
      "read ECONNRESET",
      "connect ECONNREFUSED 127.0.0.1:443",
      "503 Service Unavailable",
      "502 Bad Gateway",
      "stream closed unexpectedly",
      "connection reset by peer",
      "SDK agent.send 超时（120s）— network deadline exceeded",
      "Agent turn stopped after repeated resume attempts made no progress",
    ]) {
      expect(isRetryableRunError(s), s).toBe(true);
    }
  });

  it("鉴权/登录、额度、模型或命令不存在、中断、空消息不重试", () => {
    for (const s of [
      "401 Unauthorized: invalid api key",
      "Error: not signed in; run 'agy.exe login' to sign in",
      "quota exceeded",
      "429 Too Many Requests",
      "这个模型不可用：model not found",
      "找不到命令 agy（请先安装）",
      "已中断",
      "The operation was aborted due to timeout",
      "",
    ]) {
      expect(isRetryableRunError(s), s).toBe(false);
    }
    expect(isRetryableRunError(undefined)).toBe(false);
    // 下层标了 fatal（如非 JSON 响应、参数错误）：里面的字眼再像网络问题也不重试
    expect(isRetryableRunError(Object.assign(new Error("fetch failed"), { fatal: true }))).toBe(false);
    // 结构化标记优先于文案正则（借鉴 Flowship 错误分类）：明确标可重试才算，明确标不可重试直接否决；gRPC 16/7 是鉴权类确定性失败
    expect(isRetryableRunError(Object.assign(new Error("内部细节"), { isRetryable: true }))).toBe(true);
    expect(isRetryableRunError(Object.assign(new Error("fetch failed"), { isRetryable: false }))).toBe(false);
    expect(isRetryableRunError(Object.assign(new Error("401 unauthorized"), { isRetryable: true }))).toBe(false);
    expect(isRetryableRunError(Object.assign(new Error("network unreachable"), { code: 16 }))).toBe(false);
    expect(isRetryableRunError(Object.assign(new Error("network unreachable"), { code: 7 }))).toBe(false);
  });
});

describe("withRetry：最多 3 次、每次先通知、试满抛带次数的错", () => {
  it("失败两次后成功：retries=2，通知按 1、2 顺序来", async () => {
    const seen: number[] = [];
    let calls = 0;
    const r = await withRetry(
      async () => {
        calls++;
        if (calls < 3) throw new Error("fetch failed");
        return "好了";
      },
      {
        delaysMs: NO_WAIT,
        onRetry: n => {
          seen.push(n);
        },
      },
    );
    expect(r).toEqual({ value: "好了", retries: 2 });
    expect(calls).toBe(3);
    expect(seen).toEqual([1, 2]);
  });

  it("一直失败：共尝试 1+3 次，抛 RetryExhaustedError 且 retriesUsed=3", async () => {
    let calls = 0;
    const err = await withRetry(
      async () => {
        calls++;
        throw new Error("503 Service Unavailable");
      },
      { delaysMs: NO_WAIT },
    ).catch(e => e);
    expect(calls).toBe(1 + MAX_RETRIES);
    expect(err).toBeInstanceOf(RetryExhaustedError);
    expect(retriesUsedOf(err)).toBe(3);
    expect((err as Error).message).toContain("503");
  });

  it("不可重试的错误只试一次、原样抛出（不包装）", async () => {
    let calls = 0;
    const err = await withRetry(
      async () => {
        calls++;
        throw new Error("401 Unauthorized");
      },
      { delaysMs: NO_WAIT },
    ).catch(e => e);
    expect(calls).toBe(1);
    expect(err).not.toBeInstanceOf(RetryExhaustedError);
    expect(retriesUsedOf(err)).toBe(0);
  });

  it("已中断时不再重试", async () => {
    const ac = new AbortController();
    ac.abort();
    let calls = 0;
    const err = await withRetry(
      async () => {
        calls++;
        throw new Error("fetch failed");
      },
      { delaysMs: NO_WAIT, signal: ac.signal },
    ).catch(e => e);
    expect(calls).toBe(1);
    expect((err as Error).message).toContain("fetch failed");
  });
});

async function runModel(adapter: ModelAdapter) {
  const events: HarnessEvent[] = [];
  const result = await run({
    provider: { kind: "model", id: "t", adapter } satisfies Provider,
    tools: [],
    system: "test",
    input: "go",
    root: tmp(),
    emit: e => events.push(e),
    retryDelaysMs: NO_WAIT,
  } as Parameters<typeof run>[0]);
  return { result, events };
}

describe("loop（裸模型）：模型调用原地自动重试，对话框能看到第几次", () => {
  it("前两次连接失败、第三次成功：最终回复正常，过程流里有重试提示", async () => {
    let calls = 0;
    const adapter: ModelAdapter = {
      id: "flaky",
      async chat() {
        calls++;
        if (calls < 3) throw new Error("fetch failed");
        return say("好了");
      },
    };
    const { result, events } = await runModel(adapter);
    expect(result).toMatchObject({ reason: "final", text: "好了" });
    expect(calls).toBe(3);
    const lines = events.filter(e => e.type === "agent_progress").map(e => (e as Extract<HarnessEvent, { type: "agent_progress" }>).line);
    expect(lines).toContain("模型调用失败，正在自动重试（第 1/3 次）…");
    expect(lines).toContain("模型调用失败，正在自动重试（第 2/3 次）…");
  });

  it("试满 3 次仍失败：error 带已重试次数，done 事件也带 retries", async () => {
    let calls = 0;
    const adapter: ModelAdapter = {
      id: "down",
      async chat() {
        calls++;
        throw new Error("503 Service Unavailable");
      },
    };
    const { result, events } = await runModel(adapter);
    expect(calls).toBe(4);
    expect(result.reason).toBe("error");
    expect(result.retries).toBe(3);
    expect(result.error).toContain("已自动重试 3 次仍失败");
    expect(result.error).toContain("503");
    expect(events.find(e => e.type === "done")).toMatchObject({ retries: 3 });
  });

  it("鉴权类失败不重试：只试一次，直接按失败处理且不带 retries", async () => {
    let calls = 0;
    const adapter: ModelAdapter = {
      id: "badkey",
      async chat() {
        calls++;
        throw new Error("401 Unauthorized: invalid api key");
      },
    };
    const { result } = await runModel(adapter);
    expect(calls).toBe(1);
    expect(result.reason).toBe("error");
    expect(result.retries).toBeUndefined();
    expect(result.error).not.toContain("自动重试");
  });
});

async function runDelegate(backend: AgentBackend, caps?: Provider["caps"]) {
  const events: HarnessEvent[] = [];
  const provider: Provider = { kind: "agent", id: "ext", backend, ...(caps ? { caps } : {}) };
  const result = await run({
    provider,
    // 与 runtime 一致：能力声明归一后从 RunOptions.caps 传给 loop（loop 读这一份）
    caps: providerCaps(provider),
    tools: [],
    system: "test",
    input: "去改代码",
    root: tmp(),
    emit: e => events.push(e),
    retryDelaysMs: NO_WAIT,
  } as Parameters<typeof run>[0]);
  return { result, events };
}

describe("loop（外部 Agent）：没产出时自动重试，产出后按能否续接决定", () => {
  it("外部 Agent 返回空内容且没流出任何过程：判为失败，不当完成", async () => {
    const backend: AgentBackend = {
      id: "ext",
      async run() {
        return { text: "" };
      },
    };
    const { result } = await runDelegate(backend);
    expect(result.reason).toBe("error");
    expect(result.error).toContain("没有返回任何内容");
  });

  it("外部 Agent 流出过工具行、收尾正文为空：仍算完成（工具过程已展示）", async () => {
    const backend: AgentBackend = {
      id: "ext",
      async run(o: any) {
        o.onProgress?.("🔧 read_file a.txt", "tool");
        return { text: "" };
      },
    };
    const { result } = await runDelegate(backend);
    expect(result.reason).toBe("final");
  });

  it("启动阶段就连接失败：自动重试后成功（第几次写进过程流）", async () => {
    let calls = 0;
    const backend: AgentBackend = {
      id: "ext",
      async run() {
        calls++;
        if (calls < 3) throw new Error("connect ECONNREFUSED");
        return { text: "完成" };
      },
    };
    const { result, events } = await runDelegate(backend);
    expect(result).toMatchObject({ reason: "final", text: "完成" });
    expect(calls).toBe(3);
    const lines = events.filter(e => e.type === "agent_progress").map(e => (e as Extract<HarnessEvent, { type: "agent_progress" }>).line);
    expect(lines.some(l => l.includes("正在自动重试（第 1/3 次）"))).toBe(true);
    expect(lines.some(l => l.includes("正在自动重试（第 2/3 次）"))).toBe(true);
  });

  it("一直连接失败：试满 3 次后按外部 Agent 失败收尾，错误里写清已重试次数", async () => {
    let calls = 0;
    const backend: AgentBackend = {
      id: "ext",
      async run() {
        calls++;
        throw new Error("stream closed");
      },
    };
    const { result } = await runDelegate(backend);
    expect(calls).toBe(4);
    expect(result.reason).toBe("error");
    expect(result.retries).toBe(3);
    expect(result.error).toContain("外部 Agent 失败（已自动重试 3 次仍失败）");
  });

  it("已经产出过程、后端不能续接会话：不盲目重跑整单（只试一次）", async () => {
    let calls = 0;
    const backend: AgentBackend = {
      id: "ext",
      async run({ onProgress }) {
        calls++;
        onProgress?.("正在修改文件 x.ts", "tool");
        throw new Error("connection reset by peer");
      },
    };
    const { result } = await runDelegate(backend);
    expect(calls).toBe(1);
    expect(result.reason).toBe("error");
    expect(result.retries).toBeUndefined();
  });

  it("已经产出过程、后端能续接会话：自动重试（续接同一个 Agent 接着干）", async () => {
    let calls = 0;
    const backend: AgentBackend = {
      id: "ext",
      async run({ onProgress }) {
        calls++;
        if (calls === 1) {
          onProgress?.("正在修改文件 x.ts", "tool");
          throw new Error("connection reset by peer");
        }
        return { text: "完成" };
      },
    };
    const { result } = await runDelegate(backend, { resume: true });
    expect(result).toMatchObject({ reason: "final", text: "完成" });
    expect(calls).toBe(2);
  });

  it("后端自己会重连（selfRetrying）：外层不再叠重试", async () => {
    let calls = 0;
    const backend: AgentBackend = {
      id: "ext",
      selfRetrying: true,
      async run() {
        calls++;
        throw new Error("fetch failed");
      },
    };
    const { result } = await runDelegate(backend);
    expect(calls).toBe(1);
    expect(result.reason).toBe("error");
  });

  it("命令不存在这类确定性失败不重试", async () => {
    let calls = 0;
    const backend: AgentBackend = {
      id: "ext",
      async run() {
        calls++;
        throw new Error("找不到命令 agy（请先安装）");
      },
    };
    const { result } = await runDelegate(backend);
    expect(calls).toBe(1);
    expect(result.reason).toBe("error");
    expect(result.error).toContain("找不到命令 agy");
  });
});

describe("配置：重试退避间隔走 limits.retryDelaysMs", () => {
  it("默认 [2000, 4000, 8000]，可覆盖（测试传 [0,0,0] 不必真的等）", () => {
    expect(parseConfig({}).limits.retryDelaysMs).toEqual([2000, 4000, 8000]);
    expect(parseConfig({ limits: { retryDelaysMs: [0, 0, 0] } }).limits.retryDelaysMs).toEqual([0, 0, 0]);
  });
});

describe("失败框文案：自动重试耗尽后的提示不再让人「重试一次」", () => {
  it("兜底失败的建议改为点「继续」带进度接着做", () => {
    const e = explainRunError("外部 Agent 失败（已自动重试 3 次仍失败）：stream closed");
    expect(e.title).toContain("运行失败");
    expect(e.hints.join("\n")).toContain("点「继续」带进度接着做");
    expect(e.hints.join("\n")).not.toContain("重试一次");
  });
});
