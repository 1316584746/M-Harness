import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { formatChatContext } from "../src/channels/feishu-api";
import { groupTag, parseGroupTag, type GroupQA, type TaskGroupBinding } from "../src/channels/group-task";
import { LarkCliChannel, type LarkCliCfg } from "../src/channels/lark-cli";
import { SessionManager } from "../src/channels/session";
import type { IncomingMessage } from "../src/channels/types";
import { parseConfig } from "../src/config";
import { Runtime } from "../src/runtime";
import { startEchoLlm } from "./helpers/echo-llm";

const bind: TaskGroupBinding = { groupId: "oc_req", taskId: "t1", title: "订单退款优化", briefing: "【任务】订单退款优化", repos: [] };

describe("群消息标记", () => {
  it("群主 / 群成员 / 没有名字", () => {
    expect(groupTag(undefined, false)).toBe("[群消息]");
    expect(groupTag("张三", true)).toBe("[群消息·张三]");
    expect(groupTag("", true)).toBe("[群消息·群成员]");
    expect(groupTag("a]b [c", true)).toBe("[群消息·a b c]"); // 名字里的括号不能破坏标记
  });

  it("从事件流里的用户消息认回来", () => {
    expect(parseGroupTag("[群消息] 退款怎么走")).toEqual({ who: "群主", text: "退款怎么走" });
    expect(parseGroupTag("[群消息·张三] 退款怎么走")).toEqual({ who: "张三", text: "退款怎么走" });
    expect(parseGroupTag("退款怎么走")).toBeUndefined();
    expect(parseGroupTag("我说一句 [群消息] 不在开头")).toBeUndefined();
  });
});

describe("从群聊记录里拿提问人的名字", () => {
  it("当前这条不进上下文，但名字能拿到；机器人的名字也拿（群名册要靠它认机器人）", () => {
    const raw = JSON.stringify({
      data: {
        messages: [
          { message_id: "om_now", content: "@机器人 退款怎么走", sender: { id: "ou_a", name: "张三", sender_type: "user" } },
          { message_id: "om_1", content: "上一轮的回答", sender: { id: "cli_x", name: "M-码上到", sender_type: "app" } },
        ],
      },
    });
    const r = formatChatContext(raw, { limit: 10, excludeId: "om_now" });
    expect(r.names).toEqual({ ou_a: "张三", cli_x: "M-码上到" });
    expect(r.block).not.toContain("退款怎么走");
  });
});

describe("群成员在群里问的，主进程里答完要记到任务的事件流里", () => {
  const setup = async (over: Partial<IncomingMessage> = {}, opts: { record?: boolean; bound?: boolean } = {}) => {
    const llm = await startEchoLlm();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mh-rec-"));
    const rt = new Runtime(parseConfig({ traceDir: path.join(dir, "t"), defaultProvider: "echo", providers: { echo: llm.provider } }));
    const recs: Array<{ taskId: string; e: GroupQA }> = [];
    const sm = new SessionManager(rt, () => {}, {
      binding: id => (opts.bound === false ? undefined : id === "oc_req" ? bind : undefined),
      repoPath: () => dir,
      ...(opts.record === false ? {} : { record: (b, e) => void recs.push({ taskId: b.taskId, e }) }),
    });
    const out: string[] = [];
    const msg: IncomingMessage = { channel: "feishu-cli", conversationId: "feishu:oc_req", userId: "ou_g", userName: "张三", text: "退款怎么走", reply: async t => void out.push(t), chatId: "oc_req", isGroup: true, guest: true, ...over };
    return { sm, msg, recs, out, close: () => llm.close() };
  };

  it("群成员提问：记下谁问的、问了什么、答了什么", async () => {
    const t = await setup();
    try {
      await t.sm.handle(t.msg);
      expect(t.recs).toHaveLength(1);
      const { taskId, e } = t.recs[0];
      expect(taskId).toBe("t1");
      expect(e).toMatchObject({ userId: "ou_g", userName: "张三", guest: true, question: "退款怎么走", ok: true });
      expect(e.answer).toBe(t.out[0]);
      expect(e.answer).toContain("退款怎么走");
      expect(e.endedAt).toBeGreaterThanOrEqual(e.startedAt);
    } finally {
      await t.close();
    }
  });

  it("没绑定需求的群、单聊：不记；没有 record 能力也不报错", async () => {
    const a = await setup({}, { bound: false });
    const b = await setup({ isGroup: false, guest: false });
    const c = await setup({}, { record: false });
    try {
      await a.sm.handle(a.msg);
      await b.sm.handle(b.msg);
      await c.sm.handle(c.msg);
      expect(a.recs).toHaveLength(0);
      expect(b.recs).toHaveLength(0);
      expect(c.out).toHaveLength(1);
    } finally {
      await a.close();
      await b.close();
      await c.close();
    }
  });
});

describe("绑定的群里别的机器人 @ 进来：也派发进任务答", () => {
  const setup2 = async () => {
    const llm = await startEchoLlm();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mh-bot-"));
    const rt = new Runtime(parseConfig({ traceDir: path.join(dir, "t"), defaultProvider: "echo", providers: { echo: llm.provider } }));
    let dispatched = 0;
    const sm = new SessionManager(rt, () => {}, {
      binding: id => (id === "oc_req" ? bind : undefined),
      repoPath: () => dir,
      dispatch: async () => {
        dispatched++;
        return true;
      },
      tasks: () => [],
    });
    const out: string[] = [];
    const handle = (over: Partial<IncomingMessage>) =>
      sm.handle({ channel: "feishu-cli", conversationId: "feishu:oc_req", userId: "cli_other", userName: "江耳的机器人", text: "@机器人 确认契约", reply: async t => void out.push(t), chatId: "oc_req", isGroup: true, guest: true, ...over });
    return { handle, out, dispatched: () => dispatched, close: () => llm.close() };
  };

  it("短消息不写死罐头回复：照常派发给模型答（快慢由运行时按问题简单程度降思考强度）", async () => {
    const t = await setup2();
    try {
      await t.handle({ text: "@机器人 还在？", guest: false, userId: "ou_me" });
      expect(t.dispatched()).toBe(1);
      expect(t.out).toEqual([]);
    } finally {
      await t.close();
    }
  });

  it("机器人发送者（fromBot）派发进任务、不在通道层答；普通群成员访客不派发", async () => {
    const t = await setup2();
    try {
      await t.handle({ fromBot: true });
      expect(t.dispatched()).toBe(1);
      expect(t.out).toEqual([]);
      await t.handle({});
      expect(t.dispatched()).toBe(1);
      expect(t.out.length).toBeGreaterThan(0);
    } finally {
      await t.close();
    }
  });
});

describe("群里回答用绑定任务选的模型；没绑群用全局", () => {
  const setup3 = async (binding: TaskGroupBinding | undefined) => {
    const llm = await startEchoLlm();
    const llm2 = await startEchoLlm();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mh-model-"));
    const rt = new Runtime(parseConfig({ traceDir: path.join(dir, "t"), defaultProvider: "echo", providers: { echo: llm.provider, echo2: llm2.provider } }));
    const calls: Array<{ provider?: string; model?: string }> = [];
    const orig = rt.runTask.bind(rt);
    (rt as any).runTask = async (req: any) => {
      calls.push({ provider: req.provider, model: req.model });
      return orig(req);
    };
    const sm = new SessionManager(rt, () => {}, {
      binding: id => (binding && id === "oc_req" ? binding : undefined),
      repoPath: () => dir,
    });
    const handle = (over: Partial<IncomingMessage>) =>
      sm.handle({ channel: "feishu-cli", conversationId: "feishu:oc_req", userId: "ou_me", userName: "我", text: "你好", reply: async () => {}, chatId: "oc_req", isGroup: true, ...over });
    return { handle, calls, close: async () => { await llm.close(); await llm2.close(); } };
  };

  it("绑了任务的群：通道层回答用任务选的 provider / 模型", async () => {
    const t = await setup3({ ...bind, provider: "echo2", model: "m2" });
    try {
      await t.handle({});
      expect(t.calls).toEqual([{ provider: "echo2", model: "m2" }]);
    } finally {
      await t.close();
    }
  });

  it("绑定里没带模型信息、或根本没绑群：用全局默认", async () => {
    const a = await setup3(bind);
    const b = await setup3(undefined);
    try {
      await a.handle({});
      expect(a.calls).toEqual([{ provider: "echo", model: undefined }]);
      await b.handle({ conversationId: "feishu:ou_me", chatId: undefined, isGroup: false });
      expect(b.calls).toEqual([{ provider: "echo", model: undefined }]);
    } finally {
      await a.close();
      await b.close();
    }
  });
});

describe("通道把提问人的名字带上来", () => {
  const cfg: LarkCliCfg = { bin: "lark-cli", binArgs: [], groupRequireMention: true, replyFormat: "markdown", allowUsers: [], allowChats: [] };
  it("读群记录时顺带拿到提问人的名字", async () => {
    const history = { data: { messages: [{ message_id: "om_now", content: "x", sender: { id: "ou_asker", name: "李四", sender_type: "user" } }] } };
    const ch = new LarkCliChannel(cfg, () => {}, async args => (args.includes("+chat-messages-list") ? { code: 0, stdout: JSON.stringify(history), stderr: "" } : { code: 0, stdout: JSON.stringify({ data: { open_id: "ou_bot" } }), stderr: "" }));
    const got: IncomingMessage[] = [];
    await ch.handleEvent({ type: "im.message.receive_v1", chat_id: "oc_g", chat_type: "group", message_id: "om_now", message_type: "text", sender_id: "ou_asker", sender_type: "user", content: "@机器人 你好", mentions: [{ id: "ou_bot", key: "@_user_1", name: "机器人" }] }, m => got.push(m));
    expect(got[0].userName).toBe("李四");
  });
});
