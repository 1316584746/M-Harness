import fs from "node:fs";
import path from "node:path";
import { backupCorruptFile, writeFileAtomicSync } from "../core/atomic-file";

/**
 * 群里「@ 别人」相关的两件事：
 * 1. 名册：记住每个群里出现过的成员（真人 + 机器人）的「显示名 → open_id / cli_id」。
 *    agent 在回复正文里手打「@名字」只是纯文字，对方收不到推送、机器人也触发不了；
 *    发出去之前按名册把「@名字」换成真 @ 标签，飞书才渲染成蓝色徽标并通知到人。
 * 2. 等结果登记：回复里真 @ 了某个机器人（请它处理事）时登记一条；对方在窗口期内
 *    @ 回本机器人，消息就被认作「要等的结果」，喂回原会话续处理，而不是当新提问。
 *    登记消费即焚，落盘到一个 JSON 文件，重启不丢（过期条目自动清）。
 */

export interface ExpectEntry {
  chatId: string;
  targetId: string;
  targetName: string;
  /** 最初提问人的 id（续处理时回复要 @ 他）；拿不到时缺省 */
  fromId?: string;
  fromName?: string;
  /** 当时那句让对方处理的话（节选），续处理时喂回原会话对照 */
  task: string;
  at: number;
  exp: number;
}

export const EXPECT_TTL_MS = 2 * 3600_000;
const MAX_ROSTER_PER_CHAT = 300;
const MAX_EXPECTS = 200;

/** 名字里允许出现的字符（用来判断「@名字」后面是不是还接着名字的一部分，避免把「@王建国」误匹配成「@王建」） */
const NAME_CHAR = /[A-Za-z0-9_·.\-一-鿿]/;

interface MentionFile {
  roster: Record<string, Record<string, string>>;
  /** 同名多人的名字（落盘，重启后继续跳过转换，防 @ 错人） */
  ambig?: Record<string, string[]>;
  expects: ExpectEntry[];
}

export class MentionBook {
  /** chatId → 显示名 → id */
  private roster = new Map<string, Map<string, string>>();
  /** chatId → 反查 id → 显示名（登记时把名字带上，免得对方改名后对不上） */
  private byId = new Map<string, Map<string, string>>();
  /** chatId → 同名多人的名字（匹配时跳过，防 @ 错人） */
  private ambig = new Map<string, Set<string>>();
  private expects: ExpectEntry[] = [];

  constructor(
    private file?: string,
    private now: () => number = Date.now,
    private onError?: (e: unknown) => void,
  ) {
    this.load();
  }

  /** 记住一个群成员（事件发送者、被 @ 的人、群聊记录里的人都往这里记） */
  learn(chatId: string | undefined, id: string | undefined, name: string | undefined): void {
    if (!chatId || !id || !name) return;
    const n = name.trim();
    if (!n || n === id) return;
    let m = this.roster.get(chatId);
    if (!m) this.roster.set(chatId, (m = new Map()));
    const amb = this.ambig.get(chatId) ?? new Set<string>();
    this.ambig.set(chatId, amb);
    const prev = m.get(n);
    if (prev && prev !== id) {
      // 同一个机器人可能以两种 id 出现：它发言 / 群聊记录里学到的是 cli_（app_id），被真 @ 时学到的是 ou_（open_id）。
      // 只是 id 形式不同、其实是同一个对象，不算「同名多人」——保持先学到的、不要跳过转换（否则正文 @ 它永远转不成真 @）。
      const crossForm = (prev.startsWith("cli_") && id.startsWith("ou_")) || (prev.startsWith("ou_") && id.startsWith("cli_"));
      if (!crossForm) amb.add(n);
    } else if (!amb.has(n)) m.set(n, id);
    let rev = this.byId.get(chatId);
    if (!rev) this.byId.set(chatId, (rev = new Map()));
    rev.set(id, n);
    // 名册只会越长越大：单群上限到了就丢最先记下的（Map 保持插入序）
    while (m.size > MAX_ROSTER_PER_CHAT) {
      const first = m.keys().next().value as string;
      m.delete(first);
      amb.delete(first);
    }
    this.save();
  }

  /** 这个名字在本群唯一对应谁；查不到或同名多人时返回 undefined（宁可不转，也不能 @ 错） */
  lookup(chatId: string, name: string): string | undefined {
    if (this.ambig.get(chatId)?.has(name)) return undefined;
    return this.roster.get(chatId)?.get(name);
  }

  nameOf(chatId: string, id: string): string | undefined {
    return this.byId.get(chatId)?.get(id);
  }

  /** 可用于正文转换的候选名单（去掉同名多人的和要排除的 id，如机器人自己） */
  candidates(chatId: string, excludeId?: string): Array<{ name: string; id: string }> {
    const amb = this.ambig.get(chatId);
    const out: Array<{ name: string; id: string }> = [];
    for (const [name, id] of this.roster.get(chatId) ?? []) {
      if (amb?.has(name) || id === excludeId) continue;
      out.push({ name, id });
    }
    return out.sort((a, b) => b.name.length - a.name.length);
  }

  /** 登记「等某个机器人回话」：同一个群 + 同一个目标只留最新一条 */
  registerExpect(e: { chatId: string; targetId: string; targetName: string; fromId?: string; fromName?: string; task: string }, ttlMs = EXPECT_TTL_MS): void {
    const now = this.now();
    this.expects = this.expects.filter(x => x.exp > now && !(x.chatId === e.chatId && x.targetId === e.targetId));
    this.expects.push({ ...e, at: now, exp: now + ttlMs });
    while (this.expects.length > MAX_EXPECTS) this.expects.shift();
    this.save();
  }

  /** 对方的回复到了：命中就摘下来（消费即焚），过期或没有就返回 undefined */
  takeExpect(chatId: string, senderId: string): ExpectEntry | undefined {
    const now = this.now();
    let i = this.expects.findIndex(x => x.chatId === chatId && x.targetId === senderId);
    if (i < 0) {
      // 对方机器人两种 id 形式可能对不上（登记时存的 cli_、它回话时来的是 ou_，或反过来）：按学到的名字兜底命中
      const nm = this.byId.get(chatId)?.get(senderId);
      if (nm) i = this.expects.findIndex(x => x.chatId === chatId && x.targetName === nm);
    }
    if (i < 0) return undefined;
    const [hit] = this.expects.splice(i, 1);
    this.save();
    return hit && hit.exp > now ? hit : undefined;
  }

  private load(): void {
    if (!this.file) return;
    try {
      const j = JSON.parse(fs.readFileSync(this.file, "utf8")) as MentionFile;
      for (const [chatId, names] of Object.entries(j.roster ?? {})) {
        this.roster.set(chatId, new Map(Object.entries(names)));
        const rev = new Map<string, string>();
        for (const [name, id] of Object.entries(names)) rev.set(id, name);
        this.byId.set(chatId, rev);
      }
      for (const [chatId, names] of Object.entries(j.ambig ?? {})) this.ambig.set(chatId, new Set(names));
      const now = this.now();
      this.expects = (j.expects ?? []).filter(x => x && x.exp > now);
    } catch {
      backupCorruptFile(this.file);
      /* 没有文件 / 坏了：当作空名册（坏文件已改名备份留现场） */
    }
  }

  private save(): void {
    if (!this.file) return;
    try {
      const roster: Record<string, Record<string, string>> = {};
      for (const [chatId, m] of this.roster) roster[chatId] = Object.fromEntries(m);
      const amb: Record<string, string[]> = {};
      for (const [chatId, names] of this.ambig) if (names.size) amb[chatId] = [...names];
      writeFileAtomicSync(this.file, JSON.stringify({ roster, ambig: amb, expects: this.expects } satisfies MentionFile));
    } catch (e) {
      this.onError?.(e);
    }
  }
}

/** 代码块/行内代码原样保护；已有的 @ 标签单独拿出来规范化（见下） */
const PROTECTED = /<at\b[^>]*>(?:[^<]*<\/at>)?|`[^`\n]*`|```[\s\S]*?```/g;
const AT_PARSE = /^<at\s+(?:user_id="([^"]+)"|id=([^\s>]+))[^>]*>([^<]*)<\/at>$|^<at\s+(?:user_id="([^"]+)"|id=([^\s>]+))[^>]*>$/;

/**
 * 把正文里手打的「@名字」换成真 @ 标签（飞书渲染成徽标并推送）。
 * - text 样式消息用 `<at user_id="id">名字</at>`，但机器人（cli_）例外：降级成纯文字「@名字」——纯文本与 markdown 帖里 cli_ 的 user_id 标签飞书不认、整串原样显示给群里（实测踩过）；卡片 markdown 用 `<at id=id></at>`（见 cards.ts 的 meta.at 写法），机器人徽标只在这条路成立
 * - 名字按最长优先匹配，后面还接着名字字符时不算命中；代码里的内容不动
 * - 正文里已有的手写 @ 标签不原样放行：agent 手写时常把名字多打空格、或用错样式，
 *   飞书对不上就把整串标签原样显示给群里。能按名册对上（空格差异也算）就按名册
 *   规范名重写；和前面已转出的 @ 是同一人就丢弃手写那份（防徽标+原文双份）；
 *   对不上的 cli_ 标签降级成纯文字「@名字」，对不上的 ou_ 标签保留（本身是合法写法）。
 * 返回转换后的文本和真 @ 到的 id 列表（去重保序），供「等结果登记」使用。
 */
export function convertMentions(text: string, candidates: Array<{ name: string; id: string }>, style: "text" | "card"): { text: string; targets: string[] } {
  // 没有手打 @ 也要走：正文可能只有手写 @ 标签（手写标签里没有 @ 字符，漏了就会原样发出去）
  if (!text.includes("@") && !text.includes("<at")) return { text, targets: [] };
  const sorted = [...candidates].sort((a, b) => b.name.length - a.name.length);
  const tag = (name: string, id: string) => (style === "card" ? `<at id=${id}></at>` : id.startsWith("cli_") ? `@${name}` : `<at user_id="${id}">${name}</at>`);
  const targets: string[] = [];
  const plainTargets: string[] = [];
  const literalTargets: string[] = [];
  const addTarget = (id: string) => {
    if (id && !targets.includes(id)) targets.push(id);
  };
  const convPlain = (seg: string): string => {
    let out = "";
    let i = 0;
    while (i < seg.length) {
      const at = seg.indexOf("@", i);
      if (at < 0) {
        out += seg.slice(i);
        break;
      }
      out += seg.slice(i, at);
      const prev = at > i ? seg[at - 1]! : "";
      let hit: { name: string; id: string } | undefined;
      if (!/[A-Za-z0-9_@]/.test(prev)) {
        for (const c of sorted) {
          if (c.name && seg.startsWith(c.name, at + 1)) {
            const next = seg[at + 1 + c.name.length];
            if (next === undefined || !NAME_CHAR.test(next)) {
              hit = c;
              break;
            }
          }
        }
      }
      if (hit) {
        out += tag(hit.name, hit.id);
        addTarget(hit.id);
        if (!plainTargets.includes(hit.id)) plainTargets.push(hit.id);
        i = at + 1 + hit.name.length;
      } else {
        out += "@";
        i = at + 1;
      }
    }
    return out;
  };
  /** 手写 @ 标签规范化；解析不出来就原样返回（不回退旧行为之外再丢内容） */
  const normalizeLiteral = (raw: string): string => {
    const m = AT_PARSE.exec(raw);
    if (!m) return raw;
    const id = m[1] ?? m[2] ?? m[4] ?? m[5] ?? "";
    const inner = (m[3] ?? "").trim();
    const cand =
      sorted.find(c => c.name === inner) ??
      (inner ? sorted.find(c => c.name.replace(/\s+/g, "") === inner.replace(/\s+/g, "")) : undefined);
    if (cand) {
      // 前面手打的 @ 已把同一人转成徽标、或同款手写标签已处理过：丢弃这份，防双份
      if (plainTargets.includes(cand.id) || literalTargets.includes(cand.id)) return "";
      literalTargets.push(cand.id);
      addTarget(cand.id);
      return tag(cand.name, cand.id);
    }
    if (literalTargets.includes(id)) return "";
    literalTargets.push(id);
    if (style === "card") {
      addTarget(id);
      return `<at id=${id}></at>`;
    }
    if (id.startsWith("ou_")) {
      addTarget(id);
      return `<at user_id="${id}">${inner}</at>`;
    }
    // 认不出的 cli_ 标签：留着也是原文显示，降级成纯文字「@名字」至少干净可读
    return inner ? `@${inner}` : `@${id}`;
  };
  let out = "";
  let last = 0;
  for (const m of text.matchAll(PROTECTED)) {
    out += convPlain(text.slice(last, m.index));
    if (m[0].startsWith("<at")) {
      const norm = normalizeLiteral(m[0]);
      out += norm;
      last = m.index + m[0].length;
      if (!norm && text[last] === " ") last++; // 丢弃的手写标签顺带吞掉后面一个空格，免得留双空格
    } else {
      out += m[0];
      last = m.index + m[0].length;
    }
  }
  out += convPlain(text.slice(last));
  return { text: out, targets };
}

/** 从一段已经带 @ 标签的文本里把真 @ 到的 id 都摘出来（两种样式都认） */
export function extractAtIds(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/<at\s+(?:user_id="([^"]+)"|id=([^\s>]+))[^>]*>/g)) {
    const id = m[1] ?? m[2];
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}
