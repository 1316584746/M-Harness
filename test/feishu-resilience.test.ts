import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { progressCard } from "../src/channels/cards";
import { TIMEOUT_CODE, retryable, withRetry, type Exec } from "../src/channels/feishu-api";
import { ApprovalGate } from "../src/channels/group-task";
import { AskGate } from "../src/channels/ask-gate";
import { callTimeoutMs, runOnce, type LarkCliCfg } from "../src/channels/lark-cli";
import { SessionManager } from "../src/channels/session";
import type { StreamHandle } from "../src/channels/stream";
import type { IncomingMessage } from "../src/channels/types";
import { parseConfig } from "../src/config";
import { Runtime } from "../src/runtime";
import { startEchoLlm } from "./helpers/echo-llm";

const ok = { code: 0, stdout: "{}", stderr: "" };
const timeout = { code: TIMEOUT_CODE, stdout: "", stderr: "lark-cli 超时（15000ms）" };

describe("lark-cli 调用：哪些失败值得重试", () => {
  it("改消息 / 改卡片 / 点表情：超时和连接类错误都重试", () => {
    const patch = ["api", "PATCH", "/open-apis/im/v1/messages/om_1"];
    expect(retryable(patch, timeout)).toBe(true);
    expect(retryable(patch, { code: 1, stdout: "", stderr: "fetch failed: ECONNRESET" })).toBe(true);
    expect(retryable(["im", "+messages-edit"], { code: 1, stdout: "", stderr: "HTTP 502 bad gateway" })).toBe(true);
    expect(retryable(["im", "reactions", "create"], timeout)).toBe(true);
  });

  it("发新消息 / 新卡片：超时不重试（可能已经发出去了，会重复），连接类错误和限流才重试", () => {
    const send = ["im", "+messages-reply", "--message-id", "om_1"];
    expect(retryable(send, timeout)).toBe(false);
    expect(retryable(send, { code: 1, stdout: "", stderr: "getaddrinfo ENOTFOUND open.feishu.cn" })).toBe(true);
    expect(retryable(["im", "+messages-send"], { code: 1, stdout: "", stderr: "99991400 request trigger frequency limit" })).toBe(true);
  });

  it("权限 / 机器人不在群里 / 参数错误：不重试；成功不重试", () => {
    const patch = ["api", "PATCH", "/x"];
    expect(retryable(patch, { code: 1, stdout: "", stderr: "230002 bot not in the chat" })).toBe(false);
    expect(retryable(patch, { code: 1, stdout: "", stderr: "99991672 permission denied scope im:message" })).toBe(false);
    expect(retryable(patch, { code: 2, stdout: "", stderr: "invalid argument" })).toBe(false);
    expect(retryable(patch, ok)).toBe(false);
  });
});

describe("withRetry", () => {
  const sleeps: number[] = [];
  const sleep = async (ms: number) => void sleeps.push(ms);

  it("瞬时失败后再试，成功就返回；最多再试 2 次（间隔 0.8s / 2.5s）", async () => {
    sleeps.length = 0;
    const calls: string[] = [];
    let n = 0;
    const exec: Exec = async a => (calls.push(a.join(" ")), ++n < 3 ? timeout : ok);
    const logs: string[] = [];
    const r = await withRetry(exec, l => logs.push(l), sleep)(["api", "PATCH", "/x"]);
    expect(r).toEqual(ok);
    expect(calls).toHaveLength(3);
    expect(sleeps).toEqual([800, 2500]);
    expect(logs[0]).toContain("重试（1/2）");
  });

  it("一直失败：试满就把最后一次的结果交出去；不该重试的只调一次", async () => {
    sleeps.length = 0;
    let n = 0;
    const always: Exec = async () => (n++, timeout);
    expect(await withRetry(always, undefined, sleep)(["api", "PATCH", "/x"])).toEqual(timeout);
    expect(n).toBe(3);
    n = 0;
    const denied: Exec = async () => (n++, { code: 1, stdout: "", stderr: "230002 bot not in the chat" });
    await withRetry(denied, undefined, sleep)(["im", "+messages-reply"]);
    expect(n).toBe(1);
  });

  it("stdin 和 cwd 原样带到每一次重试", async () => {
    const seen: Array<[string | undefined, string | undefined]> = [];
    let n = 0;
    const exec: Exec = async (_a, s, c) => (seen.push([s, c]), ++n < 2 ? timeout : ok);
    await withRetry(exec, undefined, sleep)(["api", "PATCH", "/x"], "正文", "C:/tmp");
    expect(seen).toEqual([["正文", "C:/tmp"], ["正文", "C:/tmp"]]);
  });
});

describe("runOnce 超时：卡住的 lark-cli 不会堵住回复队列", () => {
  it("超过时限就杀掉子进程并返回超时；改 / 点表情 15 秒，其余 40 秒", async () => {
    expect(callTimeoutMs(["api", "PATCH", "/x"])).toBe(15_000);
    expect(callTimeoutMs(["im", "reactions", "create"])).toBe(15_000);
    expect(callTimeoutMs(["im", "+messages-reply"])).toBe(40_000);
    const cfg = { bin: process.execPath, binArgs: [] } as unknown as LarkCliCfg;
    const t0 = Date.now();
    const r = await runOnce(cfg, ["-e", "setTimeout(()=>{}, 60000)"], undefined, undefined, 300);
    expect(r.code).toBe(TIMEOUT_CODE);
    expect(r.stderr).toContain("超时");
    expect(Date.now() - t0).toBeLessThan(5000);
    const fast = await runOnce(cfg, ["-e", "console.log('hi')"], undefined, undefined, 20_000);
    expect(fast).toMatchObject({ code: 0 });
    expect(fast.stdout).toContain("hi");
  });
});

describe("没做完的卡片带「重试 / 继续」按钮", () => {
  const btn = (c: string) => JSON.parse(c).body.elements.find((e: any) => e.tag === "button");

  it("失败的卡片有按钮，值带 token；做完 / 处理中的没有", () => {
    const b = btn(progressCard("没做完", false, true, { retry: { token: "r1", label: "继续" } }));
    expect(b.text.content).toContain("继续");
    expect(b.behaviors[0]).toEqual({ type: "callback", value: { k: "mh-retry", t: "r1" } });
    expect(btn(progressCard("好了", true, false, { retry: { token: "r1", label: "重试" } }))).toBeUndefined();
    expect(btn(progressCard("进行中", false, false, { retry: { token: "r1", label: "重试" } }))).toBeUndefined();
    expect(btn(progressCard("失败但没给 token", false, true))).toBeUndefined();
  });
});


describe("会话：点「重试 / 继续」", () => {
  const bind = { groupId: "oc_g", taskId: "t1", title: "订单退款", briefing: "", repos: [], reply: "stream" as const };

  async function setup(bad = false) {
    const llm = await startEchoLlm();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mh-retry-"));
    const providers = bad ? { echo: { ...llm.provider, baseURL: "http://127.0.0.1:1" } } : { echo: llm.provider };
    const rt = new Runtime(parseConfig({ traceDir: path.join(dir, "t"), defaultProvider: "echo", providers, limits: { retryDelaysMs: [0, 0, 0] } }));
    const sm = new SessionManager(rt, () => {}, { binding: id => (id === "oc_g" ? bind : undefined), repoPath: () => dir }, new ApprovalGate(), new AskGate());
    const metas: Array<{ token: string; label: string } | undefined> = [];
    const finals: Array<{ text: string; failed: boolean }> = [];
    const base = (text: string, o: Partial<IncomingMessage> = {}): IncomingMessage => ({
      channel: "feishu-cli",
      conversationId: "feishu:oc_g",
      userId: "ou_owner",
      text,
      chatId: "oc_g",
      isGroup: true,
      reply: async () => {},
      stream: async () => {
        let meta: any;
        const h: StreamHandle = {
          setMeta: m => (meta = { ...meta, ...m }),
          update: () => {},
          finish: async (t, failed) => void (metas.push(meta?.retry), finals.push({ text: t, failed: !!failed })),
        };
        return h;
      },
      ...o,
    });
    return { sm, base, metas, finals, close: () => llm.close() };
  }
  const click = (sm: SessionManager, operator: string, t: string) => sm.handleAction({ operator, messageId: "m", value: { k: "mh-retry", t } });
  const settle = () => new Promise(r => setTimeout(r, 400));

  it("步数默认不限制（limits.maxSteps = 0）", () => {
    expect(parseConfig({}).limits.maxSteps).toBe(0);
  });

  it("答完了：卡片没有按钮", async () => {
    const h = await setup();
    try {
      await h.sm.handle(h.base("你好"));
      expect(h.finals.at(-1)).toMatchObject({ text: "【echo】你好", failed: false });
      expect(h.metas.at(-1)).toBeUndefined();
    } finally {
      await h.close();
    }
  });

  it("失败了：卡片带「重试」；只认提问的人，点一次生效一次，原样再问一遍", async () => {
    const h = await setup(true);
    try {
      await h.sm.handle(h.base("帮我查一下"));
      const r = h.metas.at(-1)!;
      expect(h.finals.at(-1)?.failed).toBe(true);
      expect(r.label).toBe("重试");
      expect(click(h.sm, "ou_other", r.token)).toBe(false);
      expect(click(h.sm, "ou_owner", r.token)).toBe(true);
      for (let i = 0; i < 300 && h.finals.length < 2; i++) await new Promise(r => setTimeout(r, 100)); // 模型连不上会自己重试几次，要等一会儿
      expect(h.finals).toHaveLength(2); // 又跑了一遍（还是失败，因为模型还是坏的）
      expect(click(h.sm, "ou_owner", r.token)).toBe(false); // 这个按钮用过了
      expect(click(h.sm, "ou_owner", "nope")).toBe(false);
      expect(h.metas.at(-1)!.token).not.toBe(r.token); // 新的失败给新的按钮
    } finally {
      await h.close();
    }
  });

  it("访客失败不给按钮；「继续」按钮发的是一句「继续」，不带原来的图片 / 群聊记录", async () => {
    const h = await setup(true);
    try {
      await h.sm.handle(h.base("访客问的", { guest: true, userId: "ou_guest" }));
      expect(h.metas.at(-1)).toBeUndefined();
      const got: IncomingMessage[] = [];
      const orig = h.sm.handle.bind(h.sm);
      h.sm.handle = m => (got.push(m), orig(m));
      const t = (h.sm as any).offerRetry(h.base("很长的任务", { images: ["C:/a.png"], context: "【群聊记录】…" }), "continue");
      expect(t.label).toBe("继续");
      expect(click(h.sm, "ou_owner", t.token)).toBe(true);
      await settle();
      expect(got[0]).toMatchObject({ text: "继续", userId: "ou_owner" });
      expect(got[0].images).toBeUndefined();
      expect(got[0].context).toBeUndefined();
    } finally {
      await h.close();
    }
  });
});