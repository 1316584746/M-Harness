import { z } from "zod";
import type { Tool } from "../core/types";
import { truncate } from "../core/context";

/** 一次 read_tool_output 最多返回多少字符 */
const MAX_PAGE = 7_000;
/** 每次运行里最多留多少条完整输出（太久远的丢掉，防止占内存） */
const MAX_KEPT = 40;

/**
 * 工具输出太长时，给模型看的只是头尾两段（见 truncate）。这里把完整输出留在本次运行里，
 * 并在截断处写明「怎么取全文」：模型用 read_tool_output 按 offset 分段读，而不是只能对着被截掉的中间猜（借鉴 Flowship 的 tool-output）。
 */
export class ToolOutputStore {
  private kept = new Map<string, string>();
  /** 有过截断才需要给模型这个工具 */
  used = false;

  /** 不超过 max 原样返回；超过就留下完整输出，返回头尾 + 取全文的提示 */
  cap(callId: string, output: string, max: number): string {
    if (output.length <= max) return output;
    this.used = true;
    this.kept.set(callId, output);
    while (this.kept.size > MAX_KEPT) this.kept.delete(this.kept.keys().next().value as string);
    return `${truncate(output, max)}\n[完整输出共 ${output.length} 字符已保存：用 read_tool_output(call_id="${callId}", offset=<起始字符位置>) 分段读取被截掉的中间部分]`;
  }

  read(callId: string, offset: number, limit: number): string {
    const full = this.kept.get(callId);
    if (full === undefined) return `没有找到 call_id=${callId} 的完整输出（只有被截断过的才保存；或者太久之前的已被清掉，请重新执行那条命令）。`;
    const start = Math.max(0, Math.min(offset, full.length));
    const end = Math.min(full.length, start + Math.max(1, Math.min(limit, MAX_PAGE)));
    const next = end < full.length ? `，下一段 offset=${end}` : "，已到结尾";
    return `[第 ${start}–${end} 字符 / 共 ${full.length}${next}]\n${full.slice(start, end)}`;
  }

  tool(): Tool {
    return {
      name: "read_tool_output",
      description: "取回之前某次工具调用被截断的完整输出。call_id 写在截断处的提示里；用 offset（字符位置）和 limit 分段读，一次最多 7000 字符。",
      risk: "read",
      schema: z.object({
        call_id: z.string().describe("被截断那次工具调用的 call_id"),
        offset: z.number().int().min(0).default(0).describe("起始字符位置，默认 0"),
        limit: z.number().int().min(1).max(MAX_PAGE).default(MAX_PAGE).describe("读多少字符，默认 7000"),
      }),
      jsonSchema: {
        type: "object",
        properties: {
          call_id: { type: "string", description: "被截断那次工具调用的 call_id" },
          offset: { type: "integer", minimum: 0, description: "起始字符位置，默认 0" },
          limit: { type: "integer", minimum: 1, maximum: MAX_PAGE, description: "读多少字符，默认 7000" },
        },
        required: ["call_id"],
      },
      run: async a => this.read(String(a.call_id), Number(a.offset ?? 0), Number(a.limit ?? MAX_PAGE)),
    };
  }
}
