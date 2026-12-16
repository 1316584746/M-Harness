import { z } from "zod";
import type { Tool } from "../core/types";
import type { McpServerStatus } from "../mcp/manager";

/**
 * find_resources：需要外界能力（查库、Redis、日志、服务器、定时任务、GitLab、发消息、查文档…）时，
 * 先自己在软件里找「已经有什么」——已配好的连接（设置 → 连接）、插件工具（含未挂载的）、MCP 服务、技能。
 * 有就直接用；确实没有，才如实告诉用户缺什么、去哪配。
 *
 * 背景：用户反馈模型动不动就说「我没有工具 / 没法做」，但软件里其实配了连接 / 插件（只是没挂载或没看）。
 */

export interface ConnectionBrief {
  name: string;
  kind: string;
  env?: string;
  machine?: string;
  enabled?: boolean;
  note?: string;
}

export const KIND_LABEL: Record<string, string> = {
  database: "数据库",
  redis: "Redis",
  server: "服务器",
  sls: "日志 SLS",
  xxljob: "XXL-JOB",
  gitlab: "GitLab",
  terminal: "内嵌终端",
};

const ONE = (s: string, n: number) => s.split(/\r?\n/)[0].slice(0, n);

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "");

/** 关键词匹配：每个词都要在名字 / 说明 / 类型里命中（忽略大小写标点）；空 query 全命中 */
const matcher = (query: string) => {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return (...parts: string[]) => {
    if (!words.length) return true;
    const hay = parts.join(" ").toLowerCase();
    const n = norm(hay);
    return words.every(w => hay.includes(w) || n.includes(norm(w)));
  };
};

export function buildFindResourcesTool(src: {
  connections(): ConnectionBrief[];
  servers(): McpServerStatus[];
  tools(): Tool[];
  skills(): Array<{ name: string; description: string }>;
  mounted(): string[];
}): Tool {
  return {
    name: "find_resources",
    description:
      "需要查库 / Redis / 日志 / 服务器 / 定时任务 / GitLab / 发消息 / 查文档 / 技能这类外界能力时，先调它看软件里已经配好什么：已配置的连接（数据库 / Redis / 服务器 / SLS / XXL-JOB / GitLab / 终端，含名字、类型、环境、是否启用）、插件工具（plugin__…，包括本轮没挂载的）、MCP 服务、技能。有就直接用（插件工具需要连接时，参数填这里连接的名字）；确实没有，再如实告诉用户缺什么、去哪配。query 可填关键词，留空列出全部。",
    risk: "read",
    schema: z.object({ query: z.string().optional().describe("关键词（能力 / 连接名 / 服务名）；留空列出全部") }),
    async run({ query }: { query?: string }) {
      const q = String(query ?? "");
      const hit = matcher(q);
      const out: string[] = [];
      const conns = src.connections().filter(c => hit(c.name, c.kind, KIND_LABEL[c.kind] ?? "", c.env ?? "", c.machine ?? "", c.note ?? ""));
      if (conns.length) {
        out.push("【连接】（软件「设置 → 连接」里配好的；插件工具需要连接时，参数填这里的名字）");
        for (const c of conns.slice(0, 30)) {
          const meta = [c.env, c.machine].filter(Boolean).join(" / ");
          out.push(`- ${KIND_LABEL[c.kind] ?? c.kind} · ${c.name}${meta ? `（${meta}）` : ""}${c.enabled === false ? "（已停用）" : "（启用中）"}${c.note ? ` ${ONE(c.note, 60)}` : ""}`);
        }
      }
      const mounted = new Set(src.mounted());
      const plugins = src.tools().filter(t => t.name.startsWith("plugin__") && hit(t.name, t.description ?? ""));
      if (plugins.length) {
        out.push("【插件工具】（plugin__…；标未挂载的用 load_tools 按关键词挂上，挂上后下一步直接调）");
        for (const t of plugins.slice(0, 30)) out.push(`- ${t.name}${mounted.has(t.name) ? "（已挂载，可直接调）" : "（未挂载）"} ${ONE(t.description ?? "", 100)}`);
      }
      const mcps = src.servers().filter(s => hit(s.name, s.state, ...(s.tools ?? []).map(t => `${t.name} ${t.description ?? ""}`)));
      if (mcps.length) {
        out.push("【MCP 服务】");
        const state: Record<string, string> = { ready: "已连接", error: "连接失败", disabled: "已停用", idle: "未连接", connecting: "连接中" };
        for (const s of mcps.slice(0, 20)) {
          out.push(`- ${s.name}：${state[s.state] ?? s.state}，${(s.tools ?? []).length} 个工具${s.error ? `（${ONE(s.error, 80)}）` : ""}`);
        }
      }
      const skills = src.skills().filter(s => !q || hit(s.name, s.description ?? ""));
      if (skills.length) {
        out.push("【技能】（先 use_skill 读说明再用）");
        for (const s of skills.slice(0, 15)) out.push(`- ${s.name}：${ONE(s.description ?? "", 80)}`);
      }
      if (out.length) {
        out.push("没找到需要的就如实告诉用户缺什么（哪个连接 / 插件 / MCP / 权限）以及去哪配：连接 → 设置 → 连接；插件 → 设置 → 插件中心；MCP → 设置 → MCP；技能 → 设置 → 技能。不要自己装客户端、也不要换别的通道硬凑。");
        return out.join("\n");
      }
      return (
        `软件里没有找到${q ? `和「${q}」匹配的` : "任何"}连接 / 插件工具 / MCP 服务。` +
        "要告诉用户具体缺什么、去哪配：连接（数据库 / Redis / 服务器 / SLS / XXL-JOB / GitLab）→ 设置 → 连接；插件 → 设置 → 插件中心；MCP → 设置 → MCP；技能 → 设置 → 技能。不要自己装客户端、也不要换别的通道硬凑。"
      );
    },
  };
}
