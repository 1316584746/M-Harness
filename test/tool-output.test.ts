import { describe, expect, it } from "vitest";
import { z } from "zod";
import { run } from "../src/core/loop";
import type { ModelAdapter, ModelReply, Msg, ToolSpec, Tool } from "../src/core/types";
import { ToolOutputStore } from "../src/tools/tool-output";

describe("工具输出太长：留下全文、能分段取回", () => {
  it("没超过上限原样返回，也不需要取回工具", () => {
    const s = new ToolOutputStore();
    expect(s.cap("c1", "短", 100)).toBe("短");
    expect(s.used).toBe(false);
  });

  it("超过上限：头尾 + 取全文的提示；read 能按 offset 分段读完", () => {
    const s = new ToolOutputStore();
    const full = Array.from({ length: 300 }, (_, i) => `line${i}`).join("\n");
    const shown = s.cap("c9", full, 200);
    expect(shown).toContain("已截断");
    expect(shown).toContain('read_tool_output(call_id="c9"');
    expect(s.used).toBe(true);
    const a = s.read("c9", 0, 100);
    expect(a).toContain("line0");
    expect(a).toContain("下一段 offset=100");
    const tail = s.read("c9", full.length - 20, 7000);
    expect(tail).toContain("已到结尾");
    expect(tail.endsWith(full.slice(-20))).toBe(true);
    expect(s.read("nope", 0, 10)).toContain("没有找到");
  });

  it("自带 loop：截断后模型拿到 read_tool_output，并读到被截掉的中间部分", async () => {
    const big = "A".repeat(6000) + "MIDDLE-SECRET" + "B".repeat(6000);
    const dump: Tool = { name: "dump", description: "d", risk: "read", schema: z.object({}), run: async () => big };
    const seen: Array<{ tools: string[]; last?: Msg }> = [];
    const script: ModelReply[] = [
      { message: { role: "assistant", content: "" }, toolCalls: [{ id: "call-1", name: "dump", args: {} }] },
      { message: { role: "assistant", content: "" }, toolCalls: [{ id: "call-2", name: "read_tool_output", args: { call_id: "call-1", offset: 5990, limit: 40 } }] },
      { message: { role: "assistant", content: "done" } },
    ];
    let i = 0;
    const model: ModelAdapter = {
      id: "m",
      async chat(messages: Msg[], tools: ToolSpec[]) {
        seen.push({ tools: tools.map(t => t.name), last: messages.at(-1) });
        return script[i++];
      },
    };
    const r = await run({ provider: { kind: "model", id: "m", adapter: model }, tools: [dump], system: "s", input: "go", root: process.cwd(), emit: () => {} });
    expect(r.reason).toBe("final");
    expect(seen[0].tools).toEqual(["dump"]); // 没截断之前不多给工具
    expect(seen[1].tools).toContain("read_tool_output");
    expect(seen[1].last?.content).toContain("已截断");
    expect(seen[2].last?.content).toContain("MIDDLE-SECRET");
  });
});
