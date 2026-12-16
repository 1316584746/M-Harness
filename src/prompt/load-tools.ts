import { z } from "zod";
import type { Tool } from "../core/types";

/**
 * load_tools：这一轮没挂上的插件 / MCP 工具，模型自己判断需要就按关键词挂上。
 * 以前【未挂载的插件】写的是「需要就请用户在话里点名」——用户嫌每次都要他点名；
 * 现在给模型一个 load_tools，自己按功能关键词查到就挂进本轮后续步骤，直接调用。
 */

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "");

/** 按关键词匹配：名字 / 说明里每个词都命中（忽略大小写和标点）；query 为空就返回全部 */
export function matchDroppedTools(dropped: Tool[], query: string): Tool[] {
  const q = query.trim();
  if (!q) return dropped;
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  return dropped.filter(t => {
    const hay = `${t.name} ${t.description ?? ""}`;
    const lower = hay.toLowerCase();
    const n = norm(hay);
    return words.every(w => lower.includes(w) || n.includes(norm(w)));
  });
}

/** 最多一次挂几个：太多会把工具说明又撑大 */
export const LOAD_TOOLS_MAX = 12;

export function buildLoadToolsTool(dropped: Tool[]): Tool {
  const groups = [...new Set(dropped.map(t => t.name.split("__").slice(0, 2).join("__")))];
  return {
    name: "load_tools",
    description:
      "把本轮按需挂载时没挂上的插件工具 / MCP 工具按关键词加载进来用：判断确实需要就自己调它，不用等用户点名。query 填功能关键词（如 日志 / 流水线 / 定时任务 / 数据库 / 服务器）或工具名 / 服务名；返回匹配到的工具名和说明，挂上后下一步就能直接调用。",
    risk: "read",
    schema: z.object({ query: z.string().describe("关键词：功能 / 工具名 / 服务名；留空列出全部没挂的") }),
    async run({ query }: { query: string }, ctx) {
      const matched = matchDroppedTools(dropped, query ?? "");
      if (!matched.length) {
        return `没有匹配「${query}」的未挂载工具。本轮可选的有：${groups.join("、")}。可以换个关键词（如功能、服务名）再调一次。`;
      }
      const mount = matched.slice(0, LOAD_TOOLS_MAX);
      ctx.addTools?.(mount);
      const lines = mount.map(t => `- ${t.name}：${String(t.description ?? "").split(/\r?\n/)[0].slice(0, 120)}`);
      const more = matched.length > mount.length ? `\n（匹配到 ${matched.length} 个，先挂了前 ${mount.length} 个；要其它再换个更准的关键词）` : "";
      return `已挂上这些工具，下一步可以直接调用：\n${lines.join("\n")}${more}`;
    },
  };
}
