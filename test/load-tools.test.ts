import { describe, expect, it } from "vitest";
import type { Msg, ModelReply, Tool } from "../src/core/types";
import { run } from "../src/core/loop";
import { buildLoadToolsTool, matchDroppedTools } from "../src/prompt/load-tools";
import { builtinTools } from "../src/tools/builtin";
import { scriptedModel } from "./helpers/echo-llm";

const t = (name: string, description = "") => ({ name, description, risk: "read", schema: { safeParse: (v: unknown) => ({ success: true, data: v }) } as any, run: async () => `${name} ok` }) as unknown as Tool;

const dropped = [t("plugin__acme_weather__get_weather", "查天气"), t("plugin__io_dbx_ssh__ssh_exec", "在服务器上执行命令看日志"), t("mcp__dbx__query", "执行 SQL")];

describe("load_tools：模型自己按关键词挂本轮没挂上的插件 / MCP 工具", () => {
  it("matchDroppedTools 按功能词 / 服务名匹配；空 query 列出全部", () => {
    expect(matchDroppedTools(dropped, "天气").map(x => x.name)).toEqual(["plugin__acme_weather__get_weather"]);
    expect(matchDroppedTools(dropped, "服务器 日志").map(x => x.name)).toEqual(["plugin__io_dbx_ssh__ssh_exec"]);
    expect(matchDroppedTools(dropped, "sql")).toEqual([dropped[2]]);
    expect(matchDroppedTools(dropped, "").length).toBe(3);
    expect(matchDroppedTools(dropped, "根本没这功能")).toEqual([]);
  });

  it("调 load_tools 把匹配到的工具挂进这一轮：下一步就能直接调用（以前会报未知工具）", async () => {
    const calls: string[] = [];
    const loop: ModelReply[] = [
      { message: { role: "assistant", content: "" }, toolCalls: [{ id: "l1", name: "load_tools", args: { query: "天气" } }] },
      { message: { role: "assistant", content: "" }, toolCalls: [{ id: "w1", name: "plugin__acme_weather__get_weather", args: {} }] },
      { message: { role: "assistant", content: "查好了" } },
    ];
    const events: any[] = [];
    const result = await run({
      provider: { kind: "model", id: "t", adapter: scriptedModel(loop) },
      tools: [...builtinTools, buildLoadToolsTool(dropped)],
      system: "test",
      input: "看天气",
      root: process.cwd(),
      emit: e => events.push(e),
    });
    expect(result.reason).toBe("final");
    expect(result.text).toBe("查好了");
    const loadOut = events.filter(e => e.type === "tool_result" && e.name === "load_tools").map(e => String(e.output)).join("\n");
    expect(loadOut).toContain("plugin__acme_weather__get_weather");
    const weather = events.find(e => e.type === "tool_call" && e.name === "plugin__acme_weather__get_weather");
    expect(weather).toBeTruthy(); // 挂上后能直接调
    expect(calls).toEqual([]);
  });

  it("找不到匹配：明确说没有并列出可选服务名（不会假装挂上）", async () => {
    const tool = buildLoadToolsTool(dropped);
    const out = await tool.run({ query: "翻译" }, { signal: new AbortController().signal, root: process.cwd() });
    expect(out).toContain("没有匹配");
    expect(out).toContain("plugin__acme_weather");
  });
});
