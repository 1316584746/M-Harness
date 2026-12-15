import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AskGate, askText, parseAskReply, type AskCardIO } from "../src/channels/ask-gate";
import { askCard, askDoneCard } from "../src/channels/cards";
import { ApprovalGate } from "../src/channels/group-task";
import { LarkCliChannel, type LarkCliCfg } from "../src/channels/lark-cli";
import { SessionManager } from "../src/channels/session";
import type { IncomingMessage } from "../src/channels/types";
import type { AskQuestion } from "../src/core/types";
import { parseConfig } from "../src/config";
import { Runtime } from "../src/runtime";
import { startEchoLlm } from "./helpers/echo-llm";

const single: AskQuestion = { id: "q1", question: "改哪个服务？", options: ["订单服务", "支付服务", "都改"], allowText: true };
const multi: AskQuestion = { id: "q2", question: "要处理哪些？", options: ["A", "B", "C"], multiple: true, allowText: false };
const free: AskQuestion = { id: "q3", question: "分支叫什么？", allowText: true };
const sig = () => new AbortController().signal;

describe("在飞书里回答 AI 的提问：解析回复", () => {
  it("字母 / 编号 / 选项原文 / 自己写的话 / 跳过", () => {
    expect(parseAskReply(single, "B")).toEqual({ answer: { id: "q1", question: single.question, picked: ["支付服务"] } });
    expect(parseAskReply(single, "选A")).toEqual({ answer: { id: "q1", question: single.question, picked: ["订单服务"] } });
    expect(parseAskReply(single, "2")).toEqual({ answer: { id: "q1", question: single.question, picked: ["支付服务"] } });
    expect(parseAskReply(single, "订单服务")).toEqual({ answer: { id: "q1", question: single.question, picked: ["订单服务"] } });
    expect(parseAskReply(single, "先别动支付，改订单").hasOwnProperty("answer")).toBe(true);
    expect(parseAskReply(single, "先别动支付，改订单")).toMatchObject({ answer: { picked: [], text: "先别动支付，改订单" } });
    expect(parseAskReply(single, "跳过")).toEqual({ skip: true });
    expect(parseAskReply(single, " Skip。")).toEqual({ skip: true });
  });

  it("单选只取第一个；多选可 A,C / 1,3；超范围提示重回", () => {
    expect(parseAskReply(single, "A,C")).toMatchObject({ answer: { picked: ["订单服务"] } });
    expect(parseAskReply(multi, "A,C")).toMatchObject({ answer: { picked: ["A", "C"] } });
    expect(parseAskReply(multi, "B C")).toMatchObject({ answer: { picked: ["B", "C"] } });
    expect(parseAskReply(single, "1,3")).toMatchObject({ answer: { picked: ["订单服务"] } });
    expect(parseAskReply(multi, "1,3")).toMatchObject({ answer: { picked: ["A", "C"] } });
    expect(parseAskReply(multi, "2 3")).toMatchObject({ answer: { picked: ["B", "C"] } });
    expect(parseAskReply(multi, "1、2、2")).toMatchObject({ answer: { picked: ["A", "B"] } });
    expect(parseAskReply(single, "9")).toMatchObject({ invalid: expect.stringContaining("没有第 9 项") });
    expect(parseAskReply(single, "Z")).toMatchObject({ invalid: expect.stringContaining("没有「Z」项") });
    expect(parseAskReply(multi, "随便")).toMatchObject({ invalid: expect.stringContaining("选项字母") }); // 不允许自己写
    expect(parseAskReply(free, "7")).toMatchObject({ answer: { text: "7" } }); // 没有选项时数字就是回答
    expect(parseAskReply(free, "   ")).toMatchObject({ invalid: expect.any(String) });
  });

  it("文字提问：带 A/B/C、说明怎么回、多选提示", () => {
    const t = askText(multi, 1, 3);
    expect(t).toContain("（2/3）");
    expect(t).toContain("A. A");
    expect(t).toContain("多选如 A,C");
    expect(t).toContain("回复字母");
    expect(askText(free, 0, 1)).toContain("直接回复你的想法");
  });
});

describe("AskGate：提问 → 等回答", () => {
  it("文字回复：只认被问的人，斜杠指令不算答案；回答完返回答案", async () => {
    const g = new AskGate();
    const sent: string[] = [];
    const p = g.ask("c1", "ou_me", [single], { send: async t => void sent.push(t) }, sig());
    await Promise.resolve();
    expect(g.has("c1")).toBe(true);
    expect(sent[0]).toContain("改哪个服务");
    expect(g.tryAnswer("c1", "ou_other", "1")).toBe(false); // 别人的话不吃
    expect(g.tryAnswer("c1", "ou_me", "/stop")).toBe(false); // 指令不吃
    expect(g.tryAnswer("c1", "ou_me", "2")).toBe(true);
    expect(await p).toEqual([{ id: "q1", question: single.question, picked: ["支付服务"] }]);
    expect(g.has("c1")).toBe(false);
    expect(g.tryAnswer("c1", "ou_me", "2")).toBe(false); // 没有待回答的了
  });

  it("多个问题按顺序一个一个问；回答不合法就提示重答、继续等", async () => {
    const g = new AskGate();
    const sent: string[] = [];
    const p = g.ask("c1", "ou_me", [single, free], { send: async t => void sent.push(t) }, sig());
    await Promise.resolve();
    expect(sent).toHaveLength(1);
    g.tryAnswer("c1", "ou_me", "8");
    expect(sent[1]).toContain("没有第 8 项");
    g.tryAnswer("c1", "ou_me", "3");
    await new Promise(r => setTimeout(r, 0));
    expect(sent[2]).toContain("分支叫什么");
    expect(sent[2]).toContain("（2/2）");
    g.tryAnswer("c1", "ou_me", "feature/refund");
    const a = await p;
    expect(a?.map(x => x.picked.concat(x.text ? [x.text] : []).join())).toEqual(["都改", "feature/refund"]);
  });

  it("回「跳过」→ 整体按跳过（null）；超时、被中断也是", async () => {
    const g = new AskGate();
    const p1 = g.ask("c1", "ou_me", [single, free], { send: async () => {} }, sig());
    await Promise.resolve();
    g.tryAnswer("c1", "ou_me", "跳过");
    expect(await p1).toBeNull();

    const quick = new AskGate(20);
    const sent: string[] = [];
    expect(await quick.ask("c1", "ou_me", [single], { send: async t => void sent.push(t) }, sig())).toBeNull();
    expect(sent.at(-1)).toContain("按自己的判断继续");

    const ctl = new AbortController();
    const p3 = g.ask("c1", "ou_me", [single], { send: async () => {} }, ctl.signal);
    await Promise.resolve();
    ctl.abort();
    expect(await p3).toBeNull();
    expect(g.has("c1")).toBe(false);
  });

  it("卡片：单选题发按钮卡，点按钮 = 回答，卡片换成结论；token 过期 / 别人点无效", async () => {
    const g = new AskGate();
    const log: string[] = [];
    let token = "";
    const card: AskCardIO = {
      open: async (t, q) => {
        token = t;
        log.push(`open:${q.id}`);
        return (result, by) => void log.push(`settle:${result}:${by ?? ""}`);
      },
    };
    const sent: string[] = [];
    const p = g.ask("c1", "ou_me", [single], { send: async t => void sent.push(t), card }, sig());
    await new Promise(r => setTimeout(r, 0));
    expect(log).toEqual(["open:q1"]);
    expect(sent).toEqual([]); // 有卡片就不再发文字
    expect(g.resolveToken(token, "ou_other", 0)).toBe(false);
    expect(g.resolveToken("nope", "ou_me", 0)).toBe(false);
    expect(g.resolveToken(token, "ou_me", 9)).toBe(false); // 没有这个选项
    expect(g.resolveToken(token, "ou_me", 1)).toBe(true);
    expect((await p)?.[0].picked).toEqual(["支付服务"]);
    expect(log[1]).toBe("settle:✅ 你选了：支付服务:");
    expect(g.resolveToken(token, "ou_me", 1)).toBe(false); // 已处理
  });

  it("卡片点「跳过」；多选 / 无选项题不用卡片；卡片发不出来退回文字", async () => {
    const g = new AskGate();
    let token = "";
    let opened = 0;
    const card: AskCardIO = { open: async t => ((token = t), opened++, () => {}) };
    const p = g.ask("c1", "ou_me", [single], { send: async () => {}, card }, sig());
    await new Promise(r => setTimeout(r, 0));
    g.resolveToken(token, "ou_me", "skip");
    expect(await p).toBeNull();

    const sent: string[] = [];
    const p2 = g.ask("c1", "ou_me", [multi], { send: async t => void sent.push(t), card }, sig());
    await new Promise(r => setTimeout(r, 0));
    expect(opened).toBe(1); // 多选没走卡片
    expect(sent[0]).toContain("A. A");
    g.tryAnswer("c1", "ou_me", "A,B");
    expect((await p2)?.[0].picked).toEqual(["A", "B"]);

    const sent3: string[] = [];
    const p3 = g.ask("c1", "ou_me", [single], { send: async t => void sent3.push(t), card: { open: async () => undefined } }, sig());
    await new Promise(r => setTimeout(r, 0));
    expect(sent3[0]).toContain("A. 订单服务");
    g.tryAnswer("c1", "ou_me", "A");
    expect((await p3)?.[0].picked).toEqual(["订单服务"]);
  });
});

describe("提问卡片内容", () => {
  it("正文列 A/B/C 说明，按钮只放短字母 + 跳过，值带 token 和序号", () => {
    const c = JSON.parse(askCard(single, 0, 1, "tok1"));
    const md = c.elements.find((e: any) => e.tag === "markdown").content as string;
    expect(md).toContain("**A.** 订单服务");
    expect(md).toContain("**B.** 支付服务");
    expect(md).toContain("**C.** 都改");
    const btns = c.elements.find((e: any) => e.tag === "action").actions;
    expect(btns.map((b: any) => b.text.content)).toEqual(["A", "B", "C", "跳过"]);
    expect(btns[1].value).toEqual({ k: "mh-ask", t: "tok1", v: 1 });
    expect(btns[3].value).toEqual({ k: "mh-ask", t: "tok1", v: "skip" });
    expect(c.header.title.content).toBe("需要你决定");
    expect(JSON.parse(askCard(single, 1, 3, "t")).header.title.content).toContain("（2/3）");
  });

  it("回答后的卡片：已回答（绿）/ 已跳过（灰），不再有按钮", () => {
    const ok = JSON.parse(askDoneCard("改哪个？", "✅ 你选了：支付服务", "张三"));
    expect(ok.header.template).toBe("green");
    expect(JSON.stringify(ok)).not.toContain('"action"');
    expect(JSON.stringify(ok)).toContain("张三");
    expect(JSON.parse(askDoneCard("改哪个？", "⏭ 已跳过")).header.template).toBe("grey");
  });
});

describe("会话里：回答不排队、按钮点击路由、/status、/new", () => {
  async function setup() {
    const llm = await startEchoLlm();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mh-ask-"));
    const rt = new Runtime(parseConfig({ traceDir: path.join(dir, "t"), defaultProvider: "echo", providers: { echo: llm.provider } }));
    const asks = new AskGate();
    const sm = new SessionManager(rt, () => {}, { binding: () => undefined, repoPath: () => dir, tasks: () => [{ groupId: "", taskId: "t1", title: "订单退款", briefing: "", repos: [] }] }, new ApprovalGate(), asks);
    const out: string[] = [];
    const say = (text: string, o: Partial<IncomingMessage> = {}) =>
      sm.handle({ channel: "feishu-cli", conversationId: "feishu:dm1", userId: "ou_owner", text, reply: async t => void out.push(t), chatId: "dm1", ...o });
    return { sm, asks, say, out, close: () => llm.close() };
  }

  it("有提问待回答时，主人的话是回答（不当新问题）；访客的话不是", async () => {
    const h = await setup();
    try {
      const p = h.asks.ask("feishu:dm1", "ou_owner", [single], { send: async () => {} }, sig());
      await Promise.resolve();
      await h.say("2", { guest: true, isGroup: true });
      expect(h.out.at(-1)).toBe("【echo】2"); // 访客的话照常当提问处理
      await h.say("2");
      expect((await p)?.[0].picked).toEqual(["支付服务"]);
      expect(h.out).toHaveLength(1); // 回答没有产生新的回复
    } finally {
      await h.close();
    }
  });

  it("卡片按钮点击经 handleAction 路由；过期的返回 false", async () => {
    const h = await setup();
    try {
      let token = "";
      const p = h.asks.ask("feishu:dm1", "ou_owner", [single], { send: async () => {}, card: { open: async t => ((token = t), () => {}) } }, sig());
      await new Promise(r => setTimeout(r, 0));
      expect(h.sm.handleAction({ operator: "ou_x", messageId: "m", value: { k: "mh-ask", t: token, v: 0 } })).toBe(false);
      expect(h.sm.handleAction({ operator: "ou_owner", messageId: "m", value: { k: "mh-ask", t: token, v: 2 } })).toBe(true);
      expect((await p)?.[0].picked).toEqual(["都改"]);
      expect(h.sm.handleAction({ operator: "ou_owner", messageId: "m", value: { k: "mh-ask", t: token, v: 2 } })).toBe(false);
      expect(h.sm.handleAction({ operator: "ou_owner", messageId: "m", value: { k: "mh-ask", t: token, v: "x" } })).toBe(false);
    } finally {
      await h.close();
    }
  });

  it("/status：模型、状态、上下文、任务数；/new = /reset；访客不能用", async () => {
    const h = await setup();
    try {
      await h.say("你好");
      await h.say("/status");
      const s = h.out.at(-1)!;
      expect(s).toContain("当前状态");
      expect(s).toContain("模型：echo");
      expect(s).toContain("状态：空闲");
      expect(s).toMatch(/上下文：\d+ 条消息/);
      expect(s).toContain("桌面端进行中的任务：1 个");
      await h.say("/new");
      expect(h.out.at(-1)).toBe("已清空上下文。");
      await h.say("/status");
      expect(h.out.at(-1)).toContain("上下文：0 条消息");
      await h.say("/status", { guest: true, isGroup: true });
      expect(h.out.at(-1)).toContain("只有机器人的主人能用");
    } finally {
      await h.close();
    }
  });
});

describe("已处理的消息 id 存盘：重启后不重复答", () => {
  const cfg: LarkCliCfg = parseConfig({ channels: { larkCli: { allowUsers: [], allowChats: [], binArgs: [] } } }).channels.larkCli!;
  const ev = (id: string) => ({ type: "im.message.receive_v1", message_id: id, sender_id: "ou_a", chat_id: "oc_1", chat_type: "p2p", message_type: "text", content: "你好" });
  const exec = async () => ({ code: 0, stdout: "{}", stderr: "" });

  it("同一个文件：第二个通道实例认得第一个处理过的消息；没有文件 / 文件损坏也不影响", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mh-seen-"));
    const f = path.join(dir, "sub", "seen.json");
    const a = new LarkCliChannel(cfg, () => {}, exec, { stateFile: f });
    const got: string[] = [];
    await a.handleEvent(ev("om_1"), m => void got.push(m.text));
    expect(got).toEqual(["你好"]);
    await new Promise(r => setTimeout(r, 700)); // 等防抖存盘
    expect(JSON.parse(fs.readFileSync(f, "utf8")).seen[0][0]).toBe("om_1");

    const b = new LarkCliChannel(cfg, () => {}, exec, { stateFile: f });
    await b.handleEvent(ev("om_1"), m => void got.push("重复:" + m.text));
    await b.handleEvent(ev("om_2"), m => void got.push("新:" + m.text));
    expect(got).toEqual(["你好", "新:你好"]);

    fs.writeFileSync(f, "{坏的");
    const c = new LarkCliChannel(cfg, () => {}, exec, { stateFile: f });
    await c.handleEvent(ev("om_1"), m => void got.push("再来:" + m.text));
    expect(got.at(-1)).toBe("再来:你好");
  });
});
