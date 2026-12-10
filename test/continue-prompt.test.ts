import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { continuePrompt, lastRunFromTurns, parseContinue, toolLinesFromMessages } from "../src/prompt/continue";
import { ApprovalGate } from "../src/channels/group-task";
import { AskGate } from "../src/channels/ask-gate";
import { SessionManager } from "../src/channels/session";
import type { IncomingMessage } from "../src/channels/types";
import { parseConfig } from "../src/config";
import type { HarnessEvent, Msg } from "../src/core/types";
import { Runtime } from "../src/runtime";
import { startEchoLlm } from "./helpers/echo-llm";

describe("认出「继续」", () => {
  it("整句就是继续的各种说法", () => {
    for (const t of ["继续", "继续。", "继续吧", "请继续", "接着做", "接着", "继续做", "继续上面的", "  继续  ", "go on", "Continue", "keep going!", "继续！！"]) expect(parseContinue(t), t).toEqual({ extra: "" });
  });

  it("带补充的：继续，再把支付也查一下", () => {
    expect(parseContinue("继续，再把支付也查一下")).toEqual({ extra: "再把支付也查一下" });
    expect(parseContinue("接着做：先别改库")).toEqual({ extra: "先别改库" });
    expect(parseContinue("继续 只看订单服务")).toEqual({ extra: "只看订单服务" });
  });

  it("正常提问不被劫持", () => {
    for (const t of ["继续检查订单", "继续教育的需求怎么做", "继续往下的 SQL 是什么", "为什么要继续", "", "接口返回继续", "下一步"]) expect(parseContinue(t), t).toBeUndefined();
    expect(parseContinue("继续，".padEnd(800, "长"))).toBeUndefined();
  });
});

describe("给模型的「继续」指令", () => {
  const last = { question: "查一下退款为什么失败", status: "max_steps" as const, error: "超过最大步数 20", text: "已经查了订单表，还差支付回调", tools: ["list_dir .", "run_command grep refund"] };

  it("没做完：带上要求、结束方式、做过的操作、最后说的话，并明确「接着做、别从头、别反问」", () => {
    const p = continuePrompt(last);
    expect(p).toContain("这不是一个新问题");
    expect(p).toContain("用户当时的要求：查一下退款为什么失败");
    expect(p).toContain("步数用完");
    expect(p).toContain("· run_command grep refund");
    expect(p).toContain("已经查了订单表，还差支付回调");
    expect(p).toContain("不要从头再来");
    expect(p).toContain("不要反问「继续什么」");
    expect(p).toContain("抓重点");
    expect(p.endsWith("\n\n")).toBe(true);
  });

  it("失败 / 中断：提醒避开同样的问题；用户补充的话按它调整方向", () => {
    const p = continuePrompt({ ...last, status: "error", error: "模型调用失败：502" }, "先别查支付");
    expect(p).toContain("失败了（模型调用失败：502）");
    expect(p).toContain("不要原样再试");
    expect(p).toContain("用户在「继续」后面补充了：先别查支付");
    expect(continuePrompt({ ...last, status: "aborted" })).toContain("被用户中断了");
  });

  it("上一轮已经答完：判断最自然的下一步，判断不出就给 2~3 个选项，不长篇复述", () => {
    const p = continuePrompt({ ...last, status: "done", error: undefined });
    expect(p).toContain("已经答完了");
    expect(p).toContain("最自然的下一步");
    expect(p).toContain("2~3 个具体可选");
    expect(p).not.toContain("不要从头再来");
  });

  it("没有上一轮的记录：让它直说没有可继续的，不编造", () => {
    const p = continuePrompt(undefined);
    expect(p).toContain("没有找到上一轮的记录");
    expect(p).toContain("不要编造");
    expect(continuePrompt(undefined, "把订单表查一下")).toContain("直接按它做");
  });

  it("过长的内容截断", () => {
    const p = continuePrompt({ ...last, question: "问".repeat(2000), text: "答".repeat(5000) });
    expect(p.length).toBeLessThan(3500);
    expect(p).toContain("已截断");
  });
});

describe("从运行记录里整理上一轮", () => {
  it("自带循环的模型：取最近 10 次工具调用", () => {
    const msgs: Msg[] = Array.from({ length: 14 }, (_, i) => ({ role: "assistant", content: "", toolCalls: [{ id: `c${i}`, name: "read_file", args: { path: `a${i}.ts` } }] }));
    const lines = toolLinesFromMessages(msgs);
    expect(lines).toHaveLength(10);
    expect(lines[0]).toContain("a4.ts");
    expect(lines.at(-1)).toContain("a13.ts");
  });

  it("桌面端对话：最近一轮跑完的（失败 / 步数用完 / 中断 / 完成），带事件里的工具和错误", () => {
    const ev = (...e: HarnessEvent[]) => e;
    const turns = [
      { role: "user" as const, text: "第一个问题" },
      { role: "assistant" as const, text: "第一个答案", status: "done" as const, events: ev({ type: "done", reason: "final", text: "第一个答案" }) },
      { role: "user" as const, text: "查退款" },
      {
        role: "assistant" as const,
        text: "",
        status: "error" as const,
        events: ev(
          { type: "tool_call", step: 1, name: "run_command", args: { command: "grep refund" } },
          { type: "agent_progress", kind: "tool", line: "🔧 read_file a.ts" },
          { type: "done", reason: "max_steps", text: "查到一半", error: "超过最大步数 20" },
        ),
      },
    ];
    const l = lastRunFromTurns(turns)!;
    expect(l).toMatchObject({ question: "查退款", status: "max_steps", error: "超过最大步数 20" });
    expect(l.tools).toEqual(['run_command {"command":"grep refund"}', "read_file a.ts"]);
    expect(lastRunFromTurns(turns.slice(0, 2))).toMatchObject({ question: "第一个问题", status: "done", text: "第一个答案" });
    expect(lastRunFromTurns([{ role: "user", text: "q" }, { role: "assistant", text: "", status: "aborted", events: [] }])).toMatchObject({ status: "aborted" });
  });

  it("还在跑的 / 飞书群里记录的 / 没跑过的不算上一轮", () => {
    expect(lastRunFromTurns([])).toBeUndefined();
    expect(lastRunFromTurns([{ role: "user", text: "q" }, { role: "assistant", text: "", status: "running", events: [] }])).toBeUndefined();
    const withGroup = [
      { role: "user" as const, text: "我的问题" },
      { role: "assistant" as const, text: "我的答案", status: "done" as const, events: [] },
      { role: "user" as const, text: "[群消息·张三] 群里问的" },
      { role: "assistant" as const, text: "群里答的", status: "done" as const, provider: "飞书群", events: [] },
    ];
    expect(lastRunFromTurns(withGroup)?.question).toBe("我的问题");
  });
});

describe("机器人：说「继续」就接着上一轮做", () => {
  it("上一轮没做完 → 继续时模型收到的是整理好的指令（含上一轮的要求），而不是光一个「继续」", async () => {
    const llm = await startEchoLlm();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mh-cont-"));
    const rt = new Runtime(parseConfig({ traceDir: path.join(dir, "t"), defaultProvider: "echo", providers: { echo: llm.provider } }));
    const inputs: string[] = [];
    const run = rt.runTask.bind(rt);
    rt.runTask = (req: any) => (inputs.push(req.input), run(req));
    const sm = new SessionManager(rt, () => {}, { binding: () => undefined, repoPath: () => dir }, new ApprovalGate(), new AskGate());
    const out: string[] = [];
    const say = (text: string, o: Partial<IncomingMessage> = {}) =>
      sm.handle({ channel: "feishu-cli", conversationId: "feishu:dm1", userId: "ou_owner", text, chatId: "dm1", reply: async t => void out.push(t), ...o });
    try {
      await say("继续"); // 还没有上一轮
      expect(inputs[0]).toContain("没有找到上一轮的记录");
      await say("查一下退款为什么失败");
      expect(inputs[1]).toBe("查一下退款为什么失败"); // 普通提问原样
      await say("继续");
      expect(inputs[2]).toContain("用户当时的要求：查一下退款为什么失败");
      expect(inputs[2]).toContain("已经答完了");
      expect(inputs[2].endsWith("继续")).toBe(true);
      await say("继续，再看看支付", {});
      expect(inputs[3]).toContain("用户在「继续」后面补充了：再看看支付");
      expect(inputs[3]).toContain("用户当时的要求：查一下退款为什么失败"); // 继续不会把「要求」改成「继续」
      await say("继续", { guest: true, isGroup: true, userId: "ou_g" });
      expect(inputs[4]).toBe("继续"); // 访客不能驱动主人的上一轮
      await say("/new");
      await say("继续");
      expect(inputs[5]).toContain("没有找到上一轮的记录");
    } finally {
      await llm.close();
    }
  });
});
