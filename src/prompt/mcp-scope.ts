import type { HostTool, Tool } from "../core/types";
import type { McpServerStatus } from "../mcp/manager";
import { KIND_LABEL } from "./resources";

/**
 * 外部 Agent（Cursor）用的 MCP 工具挂载与「全软件找工具」。
 * Agent 自己看不到本软件里配置的 MCP，所以要把已连接的 MCP 工具挂给它；
 * 用户说「用 XX mcp / XX 工具」时，它应该在整个软件里找（MCP、插件、技能），而不是只看眼前这份列表就说「没有」。
 */

/** MCP 工具总数不超过这个就全挂；超过了只挂用户点名的服务，其余靠 find_tool 查 */
export const MCP_MOUNT_ALL_LIMIT = 40;
/** 模型走 API tools 时更严：工具说明每多一份，首包思考就多拖一会儿 */
export const MCP_MOUNT_MODEL_LIMIT = 12;

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "");
const stripMcp = (s: string) => s.replace(/[-_ ]?mcp$/i, "");

/** 工具名 mcp__<服务>__<工具> 的服务段（已把非法字符换成下划线）；不是 MCP 工具返回 undefined */
export const mcpSeg = (name: string): string | undefined => (name.startsWith("mcp__") ? name.split("__")[1] : undefined);

const safe = (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, "_");

/**
 * 用户嘴里的名字 → MCP 服务名。用户很少直接说“feishu-mcp”，而是说「飞书 / 云文档 / 牛书」；
 * 靠英文名匹配会挂不上工具，模型只好去 shell 里拼 lark-cli。
 */
const SERVER_ALIASES: Array<[RegExp, RegExp]> = [
  [/feishu|lark/i, /飞书|云文档|多维表格|妙记|bitable|lark|feishu/i],
  [/create[-_]?data|wukong|造数/i, /造数|wk[-_]?create|factory|wukong/i],
  // 查库类（DBX 等）：用户说「数据清洗 / 备份 / 导出 / 看下表结构」就是要用数据库服务，按点名保护挂载，免得被工具总量封顶挤掉后 Agent 只能绕去 SSH 猜配置
  [/dbx|database|mysql|postgres/i, /数据库|查库|表结构|建表|数据清洗|清洗|备份|导出|行数|样本|慢查询|查一下表|看看表|表里|sql|mysql|postgres/i],
];

/** 这段话有没有点名这个 MCP 服务（服务名、去掉 -mcp 后缀的名字、中文别名，忽略大小写和 - _ 空格的差别） */
export function mentionsServer(text: string, server: string): boolean {
  const t = norm(text);
  if (!t) return false;
  const full = norm(server);
  const short = norm(stripMcp(server));
  if ((full.length >= 2 && t.includes(full)) || (short.length >= 4 && t.includes(short))) return true;
  return SERVER_ALIASES.some(([who, what]) => who.test(server) && what.test(text));
}

export interface McpScope {
  keep: Tool[];
  /** 没挂的服务名 */
  dropped: string[];
  /** 话里被点名的服务段（工具总量封顶时排前面先保） */
  named: string[];
  /** 用户点名了、但没能挂上的服务：名字 + 原因 */
  unavailable: Array<{ server: string; why: string }>;
}

/**
 * 挑出这一轮要挂给外部 Agent 的 MCP 工具。
 * - tools：已连接服务里的 MCP 工具（McpManager.tools()），已去掉本对话里关掉的
 * - servers：全部 MCP 服务的状态（含没连上 / 已停用的），用来告诉 Agent 点名的服务为什么没有工具
 */
export function scopeMcpTools(tools: Tool[], servers: McpServerStatus[], texts: string[], mountAllLimit = MCP_MOUNT_ALL_LIMIT): McpScope {
  const text = texts.filter(Boolean).join("\n");
  const mcpTools = tools.filter(t => mcpSeg(t.name) !== undefined);
  const segs = [...new Set(mcpTools.map(t => mcpSeg(t.name)!))];
  const named = new Set(servers.filter(s => mentionsServer(text, s.name)).map(s => safe(s.name)));
  const all = mcpTools.length <= mountAllLimit;
  const keepSeg = new Set(all ? segs : segs.filter(s => named.has(s)));
  const unavailable: McpScope["unavailable"] = [];
  for (const s of servers) {
    if (!mentionsServer(text, s.name)) continue;
    if (s.state === "disabled") unavailable.push({ server: s.name, why: "在设置里被停用了" });
    else if (s.state === "error") unavailable.push({ server: s.name, why: `连接失败：${(s.error ?? "").split(/\r?\n/)[0].slice(0, 160)}` });
    else if (s.state !== "ready") unavailable.push({ server: s.name, why: "还没连上" });
    else if (!mcpTools.some(t => mcpSeg(t.name) === safe(s.name))) unavailable.push({ server: s.name, why: "已连接，但它的工具在本对话里都被关掉了（对话框里的「MCP」可以重新开启）" });
  }
  return { keep: mcpTools.filter(t => keepSeg.has(mcpSeg(t.name)!)), dropped: segs.filter(s => !keepSeg.has(s)), named: [...named], unavailable };
}

/** 给 Agent 的提示：有哪些 MCP 工具可以直接用、点名的服务出了什么问题、点名了却找不到时怎么办 */
export function mcpNote(scope: McpScope, mounted: Tool[]): string {
  const segs = [...new Set(mounted.map(t => mcpSeg(t.name)!))];
  const lines = [
    "【MCP 与工具】用户在本软件里配置了 MCP 服务，它们的工具以 mcp__<服务>__<工具> 的名字挂在你的自定义工具里" + (segs.length ? `（已挂载：${segs.join("、")}）` : "（这一轮没有可用的）") + "。",
    "用户说「用 XX mcp / XX 工具」时：先在你的工具列表里按服务名、工具名、说明找；没有就调 find_tool 在整个软件（MCP 服务、插件、技能）里搜；找到就直接用，不要因为眼前列表里没有就回答「没有」，更不要让用户去别处配置。",
  ];
  if (scope.dropped.length) lines.push(`这一轮没挂的 MCP 服务（工具定义占地方）：${scope.dropped.join("、")}。需要时自己调 load_tools（关键词）挂上用；没有 load_tools 就先调 find_tool 查它在不在软件里，在但没挂就一句话告诉用户工具太多这轮超限了，不要让用户反复点名。`);
  for (const u of scope.unavailable) lines.push(`用户点名的 MCP 服务「${u.server}」现在不能用：${u.why}。如实告诉用户原因和该怎么处理（设置 → MCP 里重连 / 启用），不要编造它的结果。`);
  return lines.join("\n");
}

export interface FindToolSources {
  servers: () => McpServerStatus[];
  /** 软件里能用的全部工具（MCP + 插件 + 内置） */
  tools: () => Tool[];
  skills: () => Array<{ name: string; description: string }>;
  /** 软件「设置 → 连接」里已配好的连接（只给名字/类型/环境/是否启用） */
  connections?: () => Array<{ name: string; kind: string; env?: string; machine?: string; enabled?: boolean; note?: string }>;
  /** 已经挂给 Agent 的自定义工具名 */
  mounted: () => string[];
}

const ONE = (s: string, n = 100) => s.split(/\r?\n/)[0].slice(0, n);

/** find_tool：在整个软件里按关键词找工具（MCP 服务和工具、插件工具、技能），连没连上、有没有挂上都会说明 */
export function findToolHostTool(src: FindToolSources): HostTool {
  return {
    description: "在本软件里搜索可用的工具与连接：MCP 服务及其工具、插件工具、技能、已配的连接（数据库 / Redis / 服务器 / SLS / XXL-JOB / GitLab / 终端）。需要某种能力（查库、连服务器、查日志、发消息等）而你的工具列表里找不到、或不确定软件里配没配时先调它；query 填服务名或关键词（空 = 列出全部 MCP 服务与连接）。结果会写明每个服务是否已连接、工具有没有挂给你、连接是否启用。",
    inputSchema: { type: "object", properties: { query: { type: "string", description: "关键词，如 mcp 服务名、工具名、功能" } } },
    execute: async args => {
      const q = String(args?.["query"] ?? "").trim();
      const hit = (...parts: string[]) => !q || q.toLowerCase().split(/\s+/).every(w => parts.join(" ").toLowerCase().includes(w) || norm(parts.join(" ")).includes(norm(w)));
      const mounted = new Set(src.mounted());
      const out: string[] = [];
      const servers = src.servers();
      const tools = src.tools();
      const state: Record<string, string> = { ready: "已连接", error: "连接失败", disabled: "已停用", idle: "未连接", connecting: "连接中" };
      for (const s of servers) {
        const own = s.tools.map(t => ({ ...t, full: `mcp__${safe(s.name)}__${safe(t.name)}`.slice(0, 64) }));
        const match = own.filter(t => hit(s.name, t.name, t.description));
        if (!hit(s.name) && !match.length) continue;
        out.push(`MCP 服务 ${s.name}（${state[s.state] ?? s.state}${s.error ? `：${ONE(s.error, 120)}` : ""}），共 ${own.length} 个工具：`);
        for (const t of (hit(s.name) ? own : match).slice(0, 30)) out.push(`  - ${t.full}${!t.enabled ? "（在设置里被关闭）" : mounted.has(t.full) ? "（已挂给你，可直接调用）" : "（本轮没挂载）"} ${ONE(t.description)}`);
      }
      const conns = (src.connections?.() ?? []).filter(c => hit(c.name, c.kind, KIND_LABEL[c.kind] ?? "", c.env ?? "", c.machine ?? "", c.note ?? ""));
      if (conns.length) {
        out.push("已配的连接（设置 → 连接；插件工具需要连接时，参数填这里的名字）：");
        for (const c of conns.slice(0, 30)) {
          const meta = [c.env, c.machine].filter(Boolean).join(" / ");
          out.push(`  - ${KIND_LABEL[c.kind] ?? c.kind} · ${c.name}${meta ? `（${meta}）` : ""}${c.enabled === false ? "（已停用）" : "（启用中）"}${c.note ? ` ${ONE(c.note, 60)}` : ""}`);
        }
      }
      const plugin = tools.filter(t => t.name.startsWith("plugin__") && hit(t.name, t.description));
      if (plugin.length) out.push("插件工具：", ...plugin.slice(0, 30).map(t => `  - ${t.name}${mounted.has(t.name) ? "（已挂给你）" : "（本轮没挂载，需要请让用户在话里点名这个插件）"} ${ONE(t.description)}`));
      const skills = src.skills().filter(s => q && hit(s.name, s.description));
      if (skills.length) out.push("技能：", ...skills.slice(0, 20).map(s => `  - ${s.name}：${ONE(s.description)}`));
      return out.length ? out.join("\n") : `没有找到和「${q}」相关的连接、MCP 服务、插件工具或技能。可以不带 query 再调一次，列出全部。确实没有就告诉用户缺什么、去哪配（连接 → 设置 → 连接；插件 → 设置 → 插件中心；MCP → 设置 → MCP）。`;
    },
  };
}
