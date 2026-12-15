import { templateOf } from "./actionSteps";

/** 输入框里输入「/」弹出的候选：动作、技能、MCP 服务、MCP 工具 */
export type SlashKind = "action" | "skill" | "mcp" | "tool";

export interface SlashItem {
  key: string;
  kind: SlashKind;
  name: string;
  desc: string;
  /** 发给 AI 的提示词模板；{{input}} 在发送时用输入框里的指令填上。选中时不把整段塞进输入框，只挂一颗「/名称」芯片 */
  insert: string;
  /** 服务没连上等：能选，但会灰显并说明原因 */
  note?: string;
}

/** 输入框上方挂着的斜杠选项（动作 / 技能 / MCP） */
export interface SlashPick {
  key: string;
  kind: SlashKind;
  name: string;
  insert: string;
}

export const KIND_TEXT: Record<SlashKind, string> = { action: "动作", skill: "技能", mcp: "MCP", tool: "MCP 工具" };

const safe = (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, "_");

/** 光标在末尾时的「/xxx」：「/」要在开头或空白后面（所以路径 a/b 不会触发）；返回斜杠位置和斜杠后的关键词 */
export function slashQuery(input: string): { start: number; query: string } | null {
  const m = /(^|\s)\/([^\s/]*)$/.exec(input);
  if (!m) return null;
  return { start: m.index + m[1].length, query: m[2] };
}

export interface SlashSources {
  actions: Array<{ id: string; name: string; prompt: string; skill?: string; output?: string; description?: string; hidden?: boolean }>;
  skills: Array<{ name: string; description: string; enabled: boolean }>;
  mcp: Array<{ name: string; state: string; error?: string; tools: Array<{ name: string; desc: string; enabled?: boolean }> }>;
}

const STATE_NOTE: Record<string, string> = { disabled: "已停用", idle: "未连接", connecting: "连接中…", error: "连接失败" };

/** 把几处来源拼成候选列表。MCP 工具很多，只在输入了关键词时才列出来 */
export function buildSlashItems(src: SlashSources, query: string): SlashItem[] {
  const out: SlashItem[] = [];
  for (const a of src.actions) {
    if (a.hidden) continue;
    out.push({ key: `a:${a.id}`, kind: "action", name: a.name, desc: a.description || (a.skill ? `技能：${a.skill}` : a.prompt).replace(/\s+/g, " "), insert: templateOf(a) });
  }
  for (const s of src.skills) {
    if (!s.enabled) continue;
    out.push({ key: `s:${s.name}`, kind: "skill", name: s.name, desc: s.description, insert: `请使用技能「${s.name}」完成这件事：先读取该技能的完整说明，再严格按说明执行。\n\n{{input}}` });
  }
  for (const m of src.mcp) {
    const note = m.state === "ready" ? undefined : m.state === "error" && m.error ? `连接失败：${m.error.split(/\r?\n/)[0].slice(0, 80)}` : STATE_NOTE[m.state] ?? m.state;
    const live = m.tools.filter(t => t.enabled !== false);
    out.push({
      key: `m:${m.name}`,
      kind: "mcp",
      name: m.name,
      desc: note ?? (live.length ? `${live.length} 个工具：${live.slice(0, 4).map(t => t.name).join("、")}${live.length > 4 ? "…" : ""}` : "没有可用的工具"),
      insert: `请使用 MCP 服务「${m.name}」（它的工具名以 mcp__${safe(m.name)}__ 开头；列表里没有就用 find_tool 搜）完成这件事：\n\n{{input}}`,
      ...(note ? { note } : {}),
    });
    if (query) {
      for (const t of live) {
        const full = `mcp__${safe(m.name)}__${safe(t.name)}`.slice(0, 64);
        out.push({ key: `t:${full}`, kind: "tool", name: `${m.name} / ${t.name}`, desc: t.desc, insert: `请调用 MCP 工具 ${full} 完成这件事：\n\n{{input}}` });
      }
    }
  }
  return out;
}

const norm = (s: string) => s.toLowerCase().replace(/[\s\-_]+/g, "");

/** 按关键词过滤并排序：名字开头匹配 > 名字包含 > 说明包含；没有关键词时保持原顺序 */
export function filterSlash(items: SlashItem[], query: string, max = 80): SlashItem[] {
  const q = norm(query);
  if (!q) return items.filter(i => i.kind !== "tool").slice(0, max);
  const rank = (i: SlashItem) => {
    const n = norm(i.name);
    if (n.startsWith(q)) return 0;
    if (n.includes(q)) return 1;
    if (norm(i.desc).includes(q)) return 2;
    return -1;
  };
  return items
    .map((i, idx) => ({ i, r: rank(i), idx }))
    .filter(x => x.r >= 0)
    .sort((a, b) => a.r - b.r || a.idx - b.idx)
    .slice(0, max)
    .map(x => x.i);
}

/**
 * 选中一项：去掉末尾的「/xxx」，挂上芯片；输入框只留斜杠前面已有的字（通常是空的），真正指令让用户接着写。
 * 发送时用 fillSlashPick 把芯片模板和指令拼成发给 AI 的全文。
 */
export function applySlash(input: string, start: number, item: Pick<SlashItem, "key" | "kind" | "name" | "insert">): { text: string; caret: number; pick: SlashPick } {
  const head = input.slice(0, start);
  return {
    text: head,
    caret: head.length,
    pick: { key: item.key, kind: item.kind, name: item.name, insert: item.insert },
  };
}

/** 发送：芯片模板 + 输入框指令 → 发给 AI 的全文 */
export function fillSlashPick(pick: Pick<SlashPick, "insert">, input: string): string {
  const text = input.trim();
  const p = pick.insert;
  if (p.includes("{{input}}")) return p.split("{{input}}").join(text).trim();
  return text ? `${p.trim()}\n\n${text}` : p.trim();
}
