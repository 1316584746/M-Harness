import { afterEach, describe, expect, it, vi } from "vitest";
import { GroupDispatchBook } from "../desktop/main/group-dispatch";
import type { TaskGroupBinding } from "../src/channels/group-task";
import type { IncomingMessage } from "../src/channels/types";

// GroupDispatchBook 从 backend.ts 拆出（M6 通道分区第二块）：派发登记/接单超时/ack-drop/取走开跑口径不变，用假界面回调锁定
const binding = (over: Partial<TaskGroupBinding> = {}): TaskGroupBinding => ({
  groupId: "oc_1",
  taskId: "t1",
  title: "任务一",
  briefing: "",
  repos: [],
  ...over,
});

function fakeMsg(over: Partial<IncomingMessage> = {}) {
  const replies: string[] = [];
  const msg: IncomingMessage = {
    channel: "lark",
    conversationId: "oc_1",
    userId: "u1",
    userName: "张三",
    text: "这个问题怎么做",
    reply: async (t: string) => {
      replies.push(t);
    },
    chatId: "oc_1",
    ...over,
  };
  return { msg, replies };
}

function make(ready = true) {
  const sent: Array<Record<string, unknown>> = [];
  const book = new GroupDispatchBook({
    ready: () => ready,
    sendInbound: p => sent.push(p),
    groupReply: () => "whole",
  });
  return { book, sent };
}

afterEach(() => vi.restoreAllMocks());

describe("GroupDispatchBook（拆自 backend 的群消息派发记账）", () => {
  it("界面没就绪直接不派、不登记", async () => {
    const { book, sent } = make(false);
    const { msg } = fakeMsg();
    expect(await book.dispatch(binding(), msg)).toBe(false);
    expect(sent).toHaveLength(0);
    expect(book.size).toBe(0);
  });

  it("派发登记并向界面发 inbound（访客/上下文/图片字段按原样带上）；ack 接单后 dispatch 返回 true；take 取走即销号", async () => {
    const { book, sent } = make();
    const { msg } = fakeMsg({ guest: true, context: "前情", images: ["/tmp/a.png"] });
    const p = book.dispatch(binding({ reply: "stream" }), msg);
    expect(book.size).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ taskId: "t1", text: "这个问题怎么做", guest: true, from: "张三", context: "前情", images: ["/tmp/a.png"] });
    const reqId = String(sent[0].reqId);

    // 真实顺序：界面先 ack 接单（派发 promise 返回 true），run() 再 take 取走开跑
    expect(book.ack(reqId, true, false)).toBe(true);
    await expect(p).resolves.toBe(true);
    const taken = book.take(reqId);
    expect(taken?.mode).toBe("stream"); // 任务里选的回复方式优先于全局默认 whole
    expect(taken?.title).toBe("任务一");
    expect(book.size).toBe(0);
    expect(book.take(reqId)).toBeUndefined(); // 取走即销号，防重复接
  });

  it("排队时 ack 带 queued 会回群一句排队提示；ack 不存在/已销号返回 false 防重跑", async () => {
    const { book, sent } = make();
    const { msg, replies } = fakeMsg();
    const p = book.dispatch(binding(), msg);
    const reqId = String(sent[0].reqId);
    expect(book.ack(reqId, true, true)).toBe(true);
    await expect(p).resolves.toBe(true);
    expect(replies).toEqual(["收到，前面这个任务还在进行，做完就处理你这条。"]);
    // ack 本身不销号：登记要等 run() take 走才去掉（原语义，靠 take 防界面重跑同一条）
    expect(book.take(reqId)).toBeDefined();
    expect(book.ack(reqId, true, true)).toBe(false);
    expect(book.ack("没有这个", true, false)).toBe(false);
  });

  it("drop：去掉登记并把理由发回群里；对不存在的 reqId 是无操作", async () => {
    const { book, sent } = make();
    const { msg, replies } = fakeMsg();
    const p = book.dispatch(binding(), msg);
    const reqId = String(sent[0].reqId);
    book.drop(reqId, "任务已删除，这条没法处理");
    expect(book.size).toBe(0);
    expect(replies).toEqual(["任务已删除，这条没法处理"]);
    book.drop("没有这个", "x");
    // dispatch 的 promise 还悬着（drop 不 resolve 它，和拆出前一致：靠 8 秒超时自然收）——用 ack 前先把它接住避免悬挂
    expect(book.ack(reqId, false, false)).toBe(false);
    await expect(Promise.race([p, new Promise(r => setTimeout(() => r("pending"), 50))])).resolves.toBe("pending");
  });

  it("派出去超 6 小时没被取走的旧登记在下次派发时被清掉", async () => {
    const { book, sent } = make();
    const { msg } = fakeMsg();
    const first = book.dispatch(binding(), msg);
    const firstId = String(sent[0].reqId);
    const now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now + 7 * 3600_000);
    const { msg: msg2 } = fakeMsg({ text: "第二条" });
    const second = book.dispatch(binding(), msg2);
    const secondId = String(sent[1].reqId);
    expect(book.ack(firstId, true, false)).toBe(false); // 旧登记已在第二次派发时被清
    expect(book.ack(secondId, true, false)).toBe(true);
    await expect(second).resolves.toBe(true);
    // 第一条登记被清掉后 ack 不到，它靠自己的 8 秒超时自然收（不在这里等满 8 秒）
    await expect(Promise.race([first, new Promise(r => setTimeout(() => r("pending"), 50))])).resolves.toBe("pending");
  });
});
