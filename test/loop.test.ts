import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { Guardrails, approveAll } from "../src/core/guardrails";
import { ContextManager } from "../src/core/context";
import { run } from "../src/core/loop";
import type { HarnessEvent, ModelAdapter, ModelReply, Tool } from "../src/core/types";
import { scriptedModel } from "./helpers/echo-llm";
import { builtinTools } from "../src/tools/builtin";
import { askUserTool } from "../src/tools/ask-user";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "harness-"));
const call = (name: string, args: unknown, id = "c1"): ModelReply => ({
  message: { role: "assistant", content: "" },
  toolCalls: [{ id, name, args }],
});
const say = (content: string): ModelReply => ({ message: { role: "assistant", content } });

async function go(script: ModelReply[], extra: Partial<Parameters<typeof run>[0]> = {}) {
  const events: HarnessEvent[] = [];
  const root = extra.root ?? tmp();
  const result = await run({
    provider: { kind: "model", id: "t", adapter: scriptedModel(script) },
    tools: builtinTools,
    system: "test",
    input: "go",
    root,
    emit: e => events.push(e),
    ...extra,
  });
  return { result, events, root };
}

describe("agent loop", () => {
  it("无工具调用时直接返回最终回答", async () => {
    const { result } = await go([say("你好")]);
    expect(result).toMatchObject({ reason: "final", text: "你好", steps: 1 });
  });

  it("模型空回复（无正文无工具调用）判为错误，不假装完成", async () => {
    const { result } = await go([say("")]);
    expect(result.reason).toBe("error");
    expect(result.error).toContain("空回复");
  });

  it("调过工具之后收尾正文为空仍算完成（过程已展示，不误报）", async () => {
    const { result } = await go([call("read_file", { path: "nope.txt" }), say("")], { root: tmp() });
    expect(result.reason).toBe("final");
  });

  it("危险命令被护栏拦截，并把拒绝原因回填给模型", async () => {
    const { result, events } = await go(
      [call("run_command", { command: "rm -rf /" }), say("已放弃")],
      { guard: new Guardrails({ policy: { exec: "allow" } }), approve: approveAll },
    );
    expect(events.some(e => e.type === "tool_blocked")).toBe(true);
    expect(events.some(e => e.type === "tool_call")).toBe(false);
    const toolMsg = result.messages.find(m => m.role === "tool")!;
    expect(toolMsg.content).toContain("被护栏拒绝");
    expect(result.reason).toBe("final");
  });

  it("未知工具与参数错误都变成文本回填，不抛异常", async () => {
    const { result } = await go([
      call("no_such_tool", {}, "a"),
      call("read_file", { wrong: 1 }, "b"),
      say("ok"),
    ]);
    const tools = result.messages.filter(m => m.role === "tool").map(m => m.content);
    expect(tools[0]).toContain("未知工具");
    expect(tools[1]).toContain("参数错误");
    expect(result.reason).toBe("final");
  });

  it("写操作默认需要审批：拒绝时文件不会被写入", async () => {
    const root = tmp();
    const { events } = await go(
      [call("write_file", { path: "a.txt", content: "hi" }), say("done")],
      { root }, // 默认 approve = denyAll
    );
    expect(fs.existsSync(path.join(root, "a.txt"))).toBe(false);
    expect(events.find(e => e.type === "approval")).toMatchObject({ approved: false });
  });

  it("审批通过后写入成功", async () => {
    const root = tmp();
    await go([call("write_file", { path: "sub/a.txt", content: "hi" }), say("done")], { root, approve: approveAll });
    expect(fs.readFileSync(path.join(root, "sub/a.txt"), "utf8")).toBe("hi");
  });

  it("路径越界被沙箱拒绝（工具异常回填给模型）", async () => {
    const { result } = await go(
      [call("read_file", { path: "../../../../Windows/win.ini" }), say("ok")],
      { guard: new Guardrails({ policy: { read: "allow" } }) },
    );
    expect(result.messages.find(m => m.role === "tool")!.content).toContain("路径越界");
  });

  it("超过最大步数", async () => {
    const loop = Array.from({ length: 5 }, (_, i) => call("list_dir", { path: "." }, `c${i}`));
    const { result } = await go(loop, { maxSteps: 3 });
    expect(result.reason).toBe("max_steps");
    expect(result.steps).toBe(3);
  });

  it("步数用完：再让模型不调工具总结进展（不算一步），历史以总结收尾且不留「用完」提示（否则下轮模型以为自己没工具），回复「继续」能接着做", async () => {
    const loop = [...Array.from({ length: 3 }, (_, i) => call("list_dir", { path: "." }, `c${i}`)), say("已查了目录，还差改配置，建议下一步改 a.yml")];
    const { result, events } = await go(loop, { maxSteps: 3 });
    expect(result).toMatchObject({ reason: "max_steps", steps: 3, text: "已查了目录，还差改配置，建议下一步改 a.yml", error: "超过最大步数 3" });
    // 控制提示只给收尾那一轮用（model_call 里看得到），不进会话历史
    const wrapCall = events.filter(e => e.type === "model_call").at(-1) as any;
    expect(JSON.stringify(wrapCall.messages)).toContain("这一轮先停在这里");
    expect(result.messages.some(m => typeof m.content === "string" && m.content.includes("这一轮先停在这里"))).toBe(false);
    expect(result.messages.at(-1)).toMatchObject({ role: "assistant", content: "已查了目录，还差改配置，建议下一步改 a.yml" });
    expect(events.filter(e => e.type === "model_call").map(e => (e as any).step)).toEqual([1, 2, 3, 4]);
  });

  it("步数用完后模型还要调工具 / 总结失败：不留提示在历史里，历史仍以工具结果结尾", async () => {
    const loop = Array.from({ length: 5 }, (_, i) => call("list_dir", { path: "." }, `c${i}`));
    const { result } = await go(loop, { maxSteps: 2 });
    expect(result).toMatchObject({ reason: "max_steps", text: "", steps: 2 });
    expect(result.messages.some(m => typeof m.content === "string" && m.content.includes("这一轮先停在这里"))).toBe(false);
    expect(result.messages.at(-1)?.role).toBe("tool");
  });

  it("maxSteps = 0：不限步数，一直做到模型给出最终答案", async () => {
    const loop = [...Array.from({ length: 30 }, (_, i) => call("list_dir", { path: `d${i}` }, `c${i}`)), say("全查完了")];
    const { result } = await go(loop, { maxSteps: 0 });
    expect(result).toMatchObject({ reason: "final", text: "全查完了", steps: 31 });
  });

  it("不限步数时同一个调用（参数相同）重复 15 次就当卡在循环里：收尾总结，不空转", async () => {
    // 第 16 个回复是收尾总结（前 15 个都是同样的调用）；脚本里后面再多的调用也不该走到
    const loop = [...Array.from({ length: 15 }, (_, i) => call("list_dir", { path: "." }, `c${i}`)), say("卡住了，我已经查了很多遍同一个目录"), ...Array.from({ length: 20 }, (_, i) => call("list_dir", { path: "." }, `x${i}`))];
    const { result } = await go(loop, { maxSteps: 0 });
    expect(result.reason).toBe("max_steps");
    expect(result.steps).toBe(15);
    expect(result.error).toContain("重复 15 次");
    expect(result.error).toContain("list_dir");
    expect(result.text).toContain("卡住了");
    expect(result.messages.some(m => typeof m.content === "string" && m.content.includes("你在重复同样的调用"))).toBe(false);
    expect(result.messages.at(-1)).toMatchObject({ role: "assistant", content: "卡住了，我已经查了很多遍同一个目录" });
  });

  it("参数不同的调用不算重复", async () => {
    const loop = [...Array.from({ length: 20 }, (_, i) => call("list_dir", { path: `d${i}` }, `c${i}`)), say("ok")];
    expect((await go(loop, { maxSteps: 0 })).result.reason).toBe("final");
  });

  it("同轮内相同参数的只读调用不重复执行：第二次只回已读提示", async () => {
    const root = tmp();
    fs.writeFileSync(path.join(root, "big.txt"), "x".repeat(600));
    const { result } = await go(
      [call("read_file", { path: "big.txt" }, "a"), call("read_file", { path: "big.txt" }, "b"), say("done")],
      { root, guard: new Guardrails({ policy: { read: "allow" } }) },
    );
    const tools = result.messages.filter(m => m.role === "tool").map(m => m.content);
    expect(tools[0]).toContain("xxxx");
    expect(tools[0]!.length).toBeGreaterThan(400);
    expect(tools[1]).toContain("已按相同参数读取过");
    expect(tools[1]!.length).toBeLessThan(400);
    expect(result.reason).toBe("final");
  });

  it("写过文件后再次读同一文件不去重（内容可能已变）", async () => {
    const root = tmp();
    fs.writeFileSync(path.join(root, "big.txt"), "x".repeat(600));
    const { result } = await go(
      [
        call("read_file", { path: "big.txt" }, "a"),
        call("write_file", { path: "big.txt", content: "y".repeat(600) }, "b"),
        call("read_file", { path: "big.txt" }, "c"),
        say("done"),
      ],
      { root, guard: new Guardrails({ policy: { read: "allow" } }), approve: approveAll },
    );
    const tools = result.messages.filter(m => m.role === "tool").map(m => m.content);
    expect(tools[2]).toContain("yyyy");
    expect(tools[2]).not.toContain("已按相同参数读取过");
  });

  it("不限步数到 30 步会给收尾软提醒：模型调用里能看到，不进历史", async () => {
    const loop = [...Array.from({ length: 32 }, (_, i) => call("list_dir", { path: `d${i}` }, `c${i}`)), say("收尾了")];
    const { result, events } = await go(loop, { maxSteps: 0 });
    expect(result.reason).toBe("final");
    const calls = events.filter(e => e.type === "model_call").map(e => JSON.stringify((e as any).messages));
    expect(calls.some(s => s.includes("步数提醒"))).toBe(true);
    expect(events.some(e => e.type === "agent_progress")).toBe(true);
    expect(result.messages.some(m => typeof m.content === "string" && m.content.includes("步数提醒"))).toBe(false);
  });

  it("第 2 步起不再重发图片（首步带图、之后只留路径提示），历史里仍保留图片路径", async () => {
    const { result, events } = await go([call("list_dir", { path: "." }, "a"), say("done")], { images: ["C:/shots/a.png", "C:/shots/b.png"] });
    const calls = events.filter(e => e.type === "model_call").map(e => (e as any).messages as any[]);
    expect(calls[0]!.some(m => m.images?.length)).toBe(true);
    expect(calls[1]!.some(m => m.images?.length)).toBe(false);
    expect(JSON.stringify(calls[1])).toContain("已在首步提供");
    expect(result.messages.some(m => m.images?.length)).toBe(true);
    expect(result.reason).toBe("final");
  });

  it("可中断", async () => {
    const ac = new AbortController();
    ac.abort();
    const { result } = await go([say("never")], { signal: ac.signal });
    expect(result.reason).toBe("aborted");
  });

  it("模型调用失败返回 error，不抛出", async () => {
    const { result } = await go([]); // 脚本为空 → 模型抛错
    expect(result.reason).toBe("error");
    expect(result.error).toContain("模型调用失败");
  });

  it("返回的 messages 可作为下一轮 history", async () => {
    const first = await go([say("第一轮")]);
    const second = await go([say("第二轮")], { history: first.result.messages, input: "继续" });
    expect(second.result.messages.map(m => m.content)).toEqual(["go", "第一轮", "继续", "第二轮"]);
  });

  it("工具输出超长会被截断", async () => {
    const root = tmp();
    fs.writeFileSync(path.join(root, "big.txt"), "x".repeat(50_000));
    const { result } = await go([call("read_file", { path: "big.txt" }), say("ok")], {
      root,
      context: new ContextManager({ maxTokens: 100_000, maxToolOutput: 1000 }),
    });
    const out = result.messages.find(m => m.role === "tool")!.content;
    expect(out.length).toBeLessThan(1200);
    expect(out).toContain("已截断");
  });

  it("ask_user 的回答不被 maxToolOutput 截断：模型副本与事件输出都完整（自定义回答不能丢条/截碎）", async () => {
    const longText = "自定义回答" + "写".repeat(3000);
    const { result, events } = await go(
      [call("ask_user", { questions: [{ question: "追到哪一层？", options: ["追到源头"] }, { question: "先改哪章？", options: ["从01起"] }] }), say("收到")],
      {
        tools: [...builtinTools, askUserTool],
        ask: async qs => qs.map((q, i) => ({ id: q.id, question: q.question, picked: [q.options![0]], ...(i === 0 ? { text: longText } : {}) })),
        context: new ContextManager({ maxTokens: 100_000, maxToolOutput: 1000 }),
      },
    );
    const out = result.messages.find(m => m.role === "tool")!.content;
    expect(out).toContain(longText);
    expect(out).toContain("从01起");
    const emitted = events.find(e => e.type === "tool_result" && e.name === "ask_user") as Extract<HarnessEvent, { type: "tool_result" }> | undefined;
    expect(emitted?.output).toContain(longText);
    expect(emitted?.output).toContain("从01起");
  });

  it("同一次回复里的多个只读工具并行执行（模型一次发多个 read/search 不再一个个等）", async () => {
    const slow = (name: string): Tool => ({
      name,
      description: name,
      schema: { safeParse: (v: unknown) => ({ success: true, data: v }) } as any,
      risk: "read",
      run: async ({ ms }: any) => {
        await new Promise(r => setTimeout(r, ms));
        return `${name} ok`;
      },
    });
    const tools = [slow("slow_a"), slow("slow_b")];
    const multi: ModelReply = {
      message: { role: "assistant", content: "" },
      toolCalls: [
        { id: "a", name: "slow_a", args: { ms: 150 } },
        { id: "b", name: "slow_b", args: { ms: 150 } },
      ],
    };
    const t0 = Date.now();
    const { result } = await go([multi, say("done")], { tools });
    const ms = Date.now() - t0;
    expect(result.reason).toBe("final");
    expect(result.messages.filter(m => m.role === "tool").map(m => m.content)).toEqual(["slow_a ok", "slow_b ok"]);
    expect(ms).toBeLessThan(270); // 串行会 ≥ 300ms
  });

  it("只吐思考、迟迟不给工具/正文：看门狗自动停下，不空转烧满整轮超时", async () => {
    const adapter: ModelAdapter = {
      id: "thinker",
      async chat(_messages, _tools, signal, onProgress) {
        onProgress?.("Now what to change this round? 之前对齐 v3.1 了吗…", "thinking");
        await new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
        throw new Error("不该走到这里");
      },
    };
    const result = await run({ provider: { kind: "model", id: "t", adapter }, tools: builtinTools, system: "test", input: "go", root: tmp(), stallMs: 600 });
    expect(result.reason).toBe("aborted");
    expect(result.error).toContain("只有思考");
  });

  it("已经调用过工具之后继续思考：看门狗不把这一轮当空转停掉", async () => {
    let n = 0;
    const adapter: ModelAdapter = {
      id: "after-tool",
      async chat(_messages, _tools, signal, onProgress) {
        n++;
        if (n === 1) return call("list_dir", { path: "." });
        for (let i = 0; i < 8; i++) {
          if (signal.aborted) throw new Error("aborted");
          onProgress?.(`文件已经看过，正在核对第 ${i} 处图和方案…`, "thinking");
          await new Promise(r => setTimeout(r, 150));
        }
        return say("核对完了");
      },
    };
    const result = await run({ provider: { kind: "model", id: "t", adapter }, tools: builtinTools, system: "test", input: "go", root: tmp(), stallMs: 500 });
    expect(result).toMatchObject({ reason: "final", text: "核对完了" });
  });

  it("思考期间持续有正文/工具进展：看门狗不误停", async () => {
    const adapter: ModelAdapter = {
      id: "worker",
      async chat(_messages, _tools, signal, onProgress) {
        for (let i = 0; i < 8; i++) {
          if (signal.aborted) throw new Error("aborted");
          onProgress?.(`正在写第 ${i} 段`, "text");
          await new Promise(r => setTimeout(r, 250));
        }
        return say("做完了");
      },
    };
    const result = await run({ provider: { kind: "model", id: "t", adapter }, tools: builtinTools, system: "test", input: "go", root: tmp(), stallMs: 900 });
    expect(result).toMatchObject({ reason: "final", text: "做完了" });
  });
});
