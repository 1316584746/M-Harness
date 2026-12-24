import { describe, it, expect } from "vitest";
import { cursorAskTool } from "../src/models/cursor-sdk";
import { agentSafetyPrompt } from "../src/prompt/agent-safety";
import { runDelegate } from "../src/core/loop";
import type { AgentBackend, AskAnswer, AskQuestion, DelegateInput } from "../src/core/types";

const signal = new AbortController().signal;

describe("给 Cursor Agent 的 ask_user 自定义工具", () => {
  it("把问题转给操作人，回答整理成 JSON 返回", async () => {
    let got: AskQuestion[] = [];
    const tool = cursorAskTool(async qs => {
      got = qs;
      return [{ id: "q1", question: qs[0].question, picked: ["不处理"], text: "先别动" } satisfies AskAnswer];
    }, signal);
    const out = JSON.parse(await tool.execute({ questions: [{ question: "master 被占用，怎么办？", options: ["把占用方脱离", "不处理", "不处理"], multiple: false }] }));
    expect(got).toHaveLength(1);
    expect(got[0].options).toEqual(["把占用方脱离", "不处理"]); // 选项去重
    expect(got[0].allowText).toBe(true);
    expect(out.answered).toBe(true);
    expect(out.answers[0].answer).toBe("不处理；先别动");
  });
  it("操作人跳过：返回 answered=false，让 Agent 自己做假设并说明", async () => {
    const tool = cursorAskTool(async () => null, signal);
    const out = JSON.parse(await tool.execute({ questions: [{ question: "选哪个？" }] }));
    expect(out.answered).toBe(false);
    expect(out.note).toContain("假设");
  });
  it("参数不对（没有 questions / 全是空问题）：不打扰操作人，提示 Agent 重试", async () => {
    let asked = false;
    const tool = cursorAskTool(async () => ((asked = true), null), signal);
    expect(JSON.parse(await tool.execute({})).answered).toBe(false);
    expect(JSON.parse(await tool.execute({ questions: [{ question: "  " }, 3, null] })).answered).toBe(false);
    expect(asked).toBe(false);
  });
  it("等待回答期间 waiting 计数 >0（停滞判定据此暂停，答完归零）", async () => {
    const waiting = { n: 0 };
    let answer!: (a: AskAnswer[] | null) => void;
    const tool = cursorAskTool(() => new Promise<AskAnswer[] | null>(r => (answer = r)), signal, waiting);
    const running = tool.execute({ questions: [{ question: "选哪个？" }] });
    await Promise.resolve();
    expect(waiting.n).toBe(1);
    answer([{ id: "q1", question: "选哪个？", picked: [], text: "我自己填的" }]);
    const out = JSON.parse(await running);
    expect(out.answers[0].answer).toBe("我自己填的");
    expect(waiting.n).toBe(0);
  });
  it("工具带描述和 JSON Schema（Agent 才知道怎么调）", () => {
    const tool = cursorAskTool(async () => null, signal);
    expect(tool.description).toContain("向操作人提问");
    expect((tool.inputSchema as any).required).toEqual(["questions"]);
  });
});

describe("外部 Agent 的操作边界提示", () => {
  it("写明工作区、危险操作清单和「被占用不要绕过去」", () => {
    const p = agentSafetyPrompt("E:/repo", false);
    expect(p).toContain("E:/repo");
    for (const k of ["checkout", "reset --hard", "worktree", "被占用"]) expect(p).toContain(k);
  });
  it("有人可问时叫它用 ask_user；没人时叫它在回复里说明、不要自己挑", () => {
    expect(agentSafetyPrompt("x", true)).toContain("ask_user");
    expect(agentSafetyPrompt("x", false)).not.toContain("ask_user");
    expect(agentSafetyPrompt("x", false)).toContain("不要自己挑一个做");
  });
});

describe("外部 Agent 的效率提示", () => {
  it("新会话在系统要求里带上，续接旧会话时每轮任务后面再带一遍", async () => {
    expect(agentSafetyPrompt("x", false)).toContain("【效率】");
    const seen: Array<{ prompt: string; resumePrompt?: string }> = [];
    const backend: AgentBackend = { id: "fake", run: async i => (seen.push({ prompt: i.prompt, resumePrompt: i.resumePrompt }), { text: "ok" }) };
    const base = { backend, emit: () => {}, signal, input: "查一下日志", root: process.cwd(), tools: [], system: "SYS", guard: undefined as any, approve: async () => false, context: undefined as any, runId: "r", sessionKey: "s1" } as any;
    await runDelegate(base);
    expect(seen[0]!.resumePrompt).toContain("【当前任务】\n查一下日志");
    expect(seen[0]!.resumePrompt).toContain("【效率】");
  });
});

describe("runDelegate 把提问通道交给后端", () => {
  it("有 ask 就传给 backend.run，没有就不传", async () => {
    const seen: Array<DelegateInput["ask"]> = [];
    const backend: AgentBackend = { id: "fake", run: async i => (seen.push(i.ask), { text: "ok" }) };
    const base = { backend, emit: () => {}, signal, input: "hi", root: process.cwd(), tools: [], system: "", guard: undefined as any, approve: async () => false, context: undefined as any, runId: "r" } as any;
    const ask = async () => null;
    await runDelegate({ ...base, ask });
    await runDelegate({ ...base });
    expect(seen[0]).toBe(ask);
    expect(seen[1]).toBeUndefined();
  });

  it("续接会话的提示：有提问通道时点名 ask_user 弹选项卡，没有时不提", async () => {
    const seen: Array<{ resumePrompt?: string }> = [];
    const backend: AgentBackend = { id: "fake", run: async i => (seen.push({ resumePrompt: i.resumePrompt }), { text: "ok" }) };
    const base = { backend, emit: () => {}, signal, input: "hi", root: process.cwd(), tools: [], system: "", guard: undefined as any, approve: async () => false, context: undefined as any, runId: "r", sessionKey: "s1" } as any;
    await runDelegate({ ...base, ask: async () => null });
    await runDelegate({ ...base });
    expect(seen[0]!.resumePrompt).toContain("ask_user");
    expect(seen[0]!.resumePrompt).toContain("选项卡");
    expect(seen[1]!.resumePrompt).not.toContain("ask_user");
  });
});

describe("换模型 / 换 Agent 时接上上一轮的线索", () => {
  it("新开会话（没有 sessionKey）把上一轮用过的工具、文件 / 命令写进提示", async () => {
    const seen: string[] = [];
    const backend: AgentBackend = { id: "fake", run: async i => (seen.push(i.prompt), { text: "ok" }) };
    const history = [
      { role: "user" as const, content: "把方案里缺的接口补上" },
      { role: "assistant" as const, content: "", toolCalls: [{ id: "c1", name: "read_file", args: { path: "src/a.ts" } }] },
      { role: "tool" as const, toolCallId: "c1", content: "..." },
      { role: "assistant" as const, content: "补好了" },
    ];
    await runDelegate({ backend, emit: () => {}, signal, input: "继续", root: process.cwd(), tools: [], system: "", history, guard: undefined as any, approve: async () => false, context: undefined as any } as any);
    expect(seen[0]).toContain("上一轮做过的操作");
    expect(seen[0]).toContain("read_file×1");
    expect(seen[0]).toContain("src/a.ts");
  });

  it("续接旧会话时不再重复贴这些线索（它自己记得）", async () => {
    const seen: Array<{ prompt: string; resumePrompt?: string }> = [];
    const backend: AgentBackend = { id: "fake", run: async i => (seen.push({ prompt: i.prompt, resumePrompt: i.resumePrompt }), { text: "ok" }) };
    await runDelegate({ backend, emit: () => {}, signal, input: "继续", root: process.cwd(), tools: [], system: "", sessionKey: "s1", history: [{ role: "assistant", content: "", toolCalls: [{ id: "c", name: "read_file", args: { path: "a.ts" } }] }], guard: undefined as any, approve: async () => false, context: undefined as any } as any);
    expect(seen[0]!.resumePrompt).not.toContain("上一轮做过的操作");
  });
});
