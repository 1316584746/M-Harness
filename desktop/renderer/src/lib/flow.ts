import type { HarnessEvent } from "../../../shared/api";
import { displayText } from "../../../../src/models/reply-text";
import { argSummary } from "./steps";

/** 事件流里「工作过程」中的一行：思考 / 工具调用 / 状态 / 错误 */
export type FlowItem =
  | { kind: "think"; at: number; text: string }
  | { kind: "tool"; at: number; name: string; arg: string; status: "running" | "ok" | "fail"; ms?: number; output?: string; id?: string }
  | { kind: "status" | "error"; at: number; text: string };

/** 一段：AI 先说一句话（say），再做一串工作（items）——和聊天里「说明 + 工作过程」一样 */
export interface FlowSeg {
  at: number;
  say?: string;
  items: FlowItem[];
}

const TOOL_START = /^🔧\s*(\S+)\s?([\s\S]*)$/;
const TOOL_OK = /^\s*✓\s*(\S+)(?:\s*→\s*([\s\S]*))?$/;
const TOOL_FAIL = /^\s*✗\s*(\S+)\s*(?:失败)?[：:]?\s*([\s\S]*)$/;

/** 工具参数的一行摘要：`{"command":"ls"}` → `$ ls`（参数可能被截断，解析不了就用正则抠） */
export function toolArgLine(name: string, arg: string): string {
  const s = arg.trim();
  if (!s) return "";
  const grab = (k: string) => new RegExp(`"${k}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)`).exec(s)?.[1];
  const un = (v: string) => v.replace(/\\n/g, " ").replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  const cmd = grab("command") ?? grab("cmd");
  if (cmd) return `$ ${un(cmd)}`;
  // 搜索类：「模式  在哪搜」；读 / 写 / 改文件类：文件路径
  const pat = grab("pattern") ?? grab("regex") ?? grab("query") ?? grab("glob_pattern") ?? grab("globPattern") ?? grab("searchTerm");
  const where = grab("path") ?? grab("file_path") ?? grab("filePath") ?? grab("target_file") ?? grab("targetFile") ?? grab("target_directory") ?? grab("directory") ?? grab("file");
  if (pat && where) return `${un(pat)}  ·  ${un(where)}`;
  const other = pat ?? where ?? grab("url");
  if (other) return un(other);
  return s.startsWith("{") || s.startsWith("[") ? s : name === "shell" ? `$ ${s}` : s;
}

/**
 * 是不是「向用户提问」的工具调用：自带的 ask_user，或 Cursor 经 MCP 调的 ask_user（名字是 mcp，参数里 toolName 才是 ask_user，
 * 例如 custom-user-tools 的 ask_user）。后者的问题和回答也要直接留在对话里，不能藏进「其他 1 个操作」。
 */
export function isAskTool(name: string, arg: string): boolean {
  return /(^|[_.-])ask_user$/.test(name) || (name === "mcp" && /"toolName"\s*:\s*"(?:[\w.-]*[_.-])?ask_user"/.test(arg));
}

export type ToolKind = "read" | "search" | "edit" | "run" | "other";

/** 工具大类（给图标和「读取了几个文件 · 搜索了几次」的小结用）：按名字认，认不出的算 other */
export function toolKind(name: string): ToolKind {
  const n = name.toLowerCase();
  if (/(^|[_-])(grep|glob|search|find|rg|ls|list|semsearch|codebase)/.test(n) || /search|grep|glob/.test(n)) return "search";
  if (/(^|[_-])(read|cat|view)/.test(n)) return "read";
  if (/(edit|write|patch|apply|replace|create|delete|remove|mv|rename)/.test(n)) return "edit";
  if (/(shell|bash|exec|command|run|terminal|powershell|cmd)/.test(n)) return "run";
  return "other";
}

/** 一段工作过程的小结：「读取 3 个文件 · 搜索 2 次 · 执行 1 条命令 · 修改 1 个文件」，没有可归类的就返回空 */
export function itemsSummary(items: FlowItem[]): string {
  const c: Record<ToolKind, number> = { read: 0, search: 0, edit: 0, run: 0, other: 0 };
  for (const it of items) if (it.kind === "tool") c[toolKind(it.name)]++;
  const parts: string[] = [];
  if (c.read) parts.push(`读取 ${c.read} 个文件`);
  if (c.search) parts.push(`搜索 ${c.search} 次`);
  if (c.edit) parts.push(`修改 ${c.edit} 处`);
  if (c.run) parts.push(`执行 ${c.run} 条命令`);
  if (c.other) parts.push(`其他 ${c.other} 个操作`);
  return parts.join(" · ");
}

/** 事件流里是否已经有一段「正文说明」（ft-say）；没有则 UI 可用 turn.text 兜底 */
export function flowHasSay(events: HarnessEvent[]): boolean {
  return buildFlow(events, undefined).some(s => !!s.say?.trim());
}

/** 把一轮的事件按时间整理成「说明 + 工作过程」的段落；times 与 events 一一对应（缺失时用 fallback 时间） */
// 同一批事件反复 build（每次按键重渲染都会走一遍）直接复用结果，否则长任务 + 几十轮历史时，输入框每敲一个字都要把所有轮的工具行重算一遍。
// 缓存要能同时存多个（times + fallbackAt 不同的调用）：FlowTranscript / ProcessSteps 传了 times，flowHasSay 不传——
// 以前只存一份，两个调用轮流把它覆盖掉，结果每敲一个字所有轮都要重算两遍（输入框又变卡了）。
const FLOW_CACHE = new WeakMap<HarnessEvent[], Array<{ times?: number[]; at: number; segs: FlowSeg[] }>>();
const FLOW_CACHE_MAX = 4;
/** 两段思考是不是同一段内容（忽略空白；互相包含也算）：模型回复的 reasoning 重贴 / 推导的 body 雷同于思考时去重 */
const normThought = (s: string) => s.replace(/\s+/g, " ").trim();
const sameThought = (a: string, b: string): boolean => {
  const x = normThought(a);
  const y = normThought(b);
  if (!x || !y) return false;
  return x === y || x.includes(y) || y.includes(x);
};
/** 单测用：真的算了几次（缓存命中不算） */
let flowBuilds = 0;
export const __flowBuildsForTest = (): number => flowBuilds;

export function buildFlow(events: HarnessEvent[], times: number[] | undefined, fallbackAt = 0): FlowSeg[] {
  const list = FLOW_CACHE.get(events) ?? [];
  const hit = list.find(e => e.times === times && e.at === fallbackAt);
  if (hit) return hit.segs;
  const segs = buildFlowUncached(events, times, fallbackAt);
  flowBuilds++;
  list.unshift({ times, at: fallbackAt, segs });
  if (list.length > FLOW_CACHE_MAX) list.length = FLOW_CACHE_MAX;
  FLOW_CACHE.set(events, list);
  return segs;
}

function buildFlowUncached(events: HarnessEvent[], times: number[] | undefined, fallbackAt = 0): FlowSeg[] {
  const segs: FlowSeg[] = [];
  const at = (i: number) => (times && times.length === events.length ? times[i] : fallbackAt);
  const cur = (t: number): FlowSeg => segs[segs.length - 1] ?? (segs.push({ at: t, items: [] }), segs[0]);
  // 命令行 Agent 的输出是一行一条（要补换行）；Cursor SDK 的回复是一小段一小段的增量（直接首尾相接）
  const lineMode = events.some(e => e.type === "agent_progress" && e.kind === "status" && e.line.startsWith("已启动 "));
  const say = (text: string, t: number, sep: string) => {
    const c = segs[segs.length - 1];
    // 纯空白（流式增量里的换行）：接在已有的话后面要留着，但不能单独起一段 / 开一个空白说明
    if (!text.trim() && !(c && !c.items.length && c.say)) return;
    if (c && !c.items.length) c.say = c.say ? c.say + sep + text : text;
    else segs.push({ at: t, say: text, items: [] });
  };
  const lastRunning = (s: FlowSeg | undefined, name: string, id?: string) => {
    if (!s) return undefined;
    for (let k = s.items.length - 1; k >= 0; k--) {
      const it = s.items[k];
      if (it.kind === "tool" && it.status === "running" && (id ? it.id === id : it.name === name)) return it;
    }
    return undefined;
  };
  /** 工具结果可能落在后一段（中间插了说明），从后往前找 */
  const findRunning = (name: string, id?: string) => {
    for (let k = segs.length - 1; k >= 0; k--) {
      const t = lastRunning(segs[k], name, id);
      if (t) return t;
    }
    return undefined;
  };

  events.forEach((e, i) => {
    const t = at(i);
    switch (e.type) {
      case "agent_progress": {
        const kind = e.kind ?? "text";
        if (kind === "text") {
          say(e.line, t, lineMode ? "\n" : "");
        } else if (kind === "thinking") {
          const c = cur(t);
          const last = c.items[c.items.length - 1];
          if (last?.kind === "think") last.text = (last.text + e.line).slice(-6000);
          else if (e.line.trim()) c.items.push({ kind: "think", at: t, text: e.line });
        } else if (kind === "tool") {
          const ok = TOOL_OK.exec(e.line);
          const start = TOOL_START.exec(e.line);
          if (ok) {
            const tool = findRunning(ok[1]);
            if (tool) Object.assign(tool, { status: "ok", ms: Math.max(0, t - tool.at), output: ok[2] });
            else cur(t).items.push({ kind: "tool", at: t, name: ok[1], arg: "", status: "ok", output: ok[2] });
          } else if (start) {
            // 旧存档可能已把「🔧 发起」和「✓ 完成」拼成一行（瘦身合并过的）：尾部带同名 ✓ 结果就直接按完成收，问答记录才画得出来
            const m = /\s*✓\s*(\S+)\s*→\s*([\s\S]*)$/.exec(start[2]);
            if (m && m[1] === start[1]) cur(t).items.push({ kind: "tool", at: t, name: start[1], arg: start[2].slice(0, m.index), status: "ok", output: m[2] });
            else cur(t).items.push({ kind: "tool", at: t, name: start[1], arg: start[2], status: "running" });
          }
        } else if (kind === "error") {
          const f = TOOL_FAIL.exec(e.line);
          const tool = f && findRunning(f[1]);
          if (tool) Object.assign(tool, { status: "fail", ms: Math.max(0, t - tool.at), output: f![2] || e.line.trim() });
          else cur(t).items.push({ kind: "error", at: t, text: e.line.trim() });
        }
        // 状态行（已创建 / 已提交 / 运行结束）不是「步骤」，不进工作过程
        break;
      }
      case "model_reply": {
        // 正式正文 → 对话主文；思考链 → 折叠「思考」。流式已通过 agent_progress 推过的，用终稿对齐，不重复整段再贴
        const content = e.reply.message.content?.trim();
        const reasoning = e.reply.message.reasoning?.trim();
        let think: Extract<FlowItem, { kind: "think" }> | undefined;
        if (reasoning) {
          for (let k = segs.length - 1; k >= 0 && !think; k--) {
            const items = segs[k].items;
            for (let j = items.length - 1; j >= 0; j--) {
              const it = items[j];
              if (it.kind === "think") {
                think = it;
                break;
              }
            }
          }
          if (think) think.text = reasoning.slice(0, 6000);
          else cur(t).items.push({ kind: "think", at: t, text: reasoning.slice(0, 6000) });
        }
        // 正文空但思考里能抽出结论时，也要写进主回复（否则只见「工作过程」、对话区空白）
        const shown = (content || displayText(e.reply.message)).trim();
        // 只是把思考本身当正文（displayText 从 reasoning 兑底、且几乎是整段思考）时：不另起一段 say——否则运行中撕开事件流时，同一段思考会先以 say 转 think 再跟真 think 重复两行；从思考里抽出来的短结论不算（那是真要显示的）
        const dupThink = !content && !!think && sameThought(think.text, shown) && normThought(shown).length >= normThought(think.text).length * 0.8;
        if (shown && !shown.startsWith("（本轮只有思考过程") && !dupThink) {
          let target: FlowSeg | undefined;
          for (let k = segs.length - 1; k >= 0; k--) {
            if (segs[k].say != null && segs[k].say !== "") {
              target = segs[k];
              break;
            }
          }
          const existing = target?.say;
          if (existing != null && (existing === shown || shown.startsWith(existing) || existing.startsWith(shown))) {
            target!.say = shown;
          } else {
            say(shown, t, "\n\n");
          }
        }
        break;
      }
      case "done": {
        // finish() 里的 displayText：事件流若还没正文，用它兜底进主回复
        const text = e.text?.trim();
        if (e.reason === "final" && text && !segs.some(s => s.say?.trim())) say(text, t, "\n\n");
        break;
      }
      case "tool_call":
        cur(t).items.push({ kind: "tool", at: t, name: e.name, arg: argSummary(e.name, e.args), status: "running", ...(e.id ? { id: e.id } : {}) });
        break;
      case "tool_result": {
        const tool = findRunning(e.name, e.id);
        if (tool) Object.assign(tool, { status: "ok", ms: e.ms, output: e.output });
        break;
      }
      case "tool_blocked":
        cur(t).items.push({ kind: "tool", at: t, name: e.name, arg: "", status: "fail", output: e.reason });
        break;
      default:
        break;
    }
  });
  return segs;
}

/** 一段「工作过程」的统计：几步、用了多久（最后一段还在跑时算到 now） */
export function segStats(seg: FlowSeg, endAt: number): { steps: number; ms: number } {
  const first = seg.items[0]?.at ?? seg.at;
  return { steps: seg.items.length, ms: Math.max(0, endAt - first) };
}

/**
 * 一轮中途失败（超时 / 中断 / 出错）后，给「继续」用的进度摘要：已经说过的话、读过的文件、搜过的内容、跑过的命令。
 * 重试是新开一个 Agent，它看不到上一轮的上下文，靠这份摘要接着做，不用从头再读一遍。总长度有上限。
 */
export function progressDigest(events: HarnessEvent[], times?: number[], maxChars = 6000): string {
  const segs = buildFlow(events, times, 0);
  const says = segs.map(s => s.say?.replace(/\s+/g, " ").trim()).filter((x): x is string => !!x);
  const uniq = (xs: string[]) => [...new Set(xs.filter(Boolean))];
  const items = segs.flatMap(s => s.items).filter((x): x is Extract<FlowItem, { kind: "tool" }> => x.kind === "tool" && x.status !== "fail");
  const line = (it: Extract<FlowItem, { kind: "tool" }>) => toolArgLine(it.name, it.arg).replace(/\s+/g, " ").slice(0, 160);
  const reads = uniq(items.filter(it => toolKind(it.name) === "read").map(line));
  const searches = uniq(items.filter(it => toolKind(it.name) === "search").map(line));
  const runs = uniq(items.filter(it => toolKind(it.name) === "run").map(line));
  const edits = uniq(items.filter(it => toolKind(it.name) === "edit").map(line));
  const part = (title: string, xs: string[], n: number) => (xs.length ? `${title}（${xs.length}）：\n${xs.slice(0, n).map(x => `- ${x}`).join("\n")}${xs.length > n ? `\n- …另有 ${xs.length - n} 条` : ""}` : "");
  const out = [
    says.length ? `上次过程中说过的话（按时间）：\n${says.slice(-12).map(x => `- ${x.slice(0, 200)}`).join("\n")}` : "",
    part("已读过的文件", reads, 80),
    part("已搜索过", searches, 40),
    part("已执行过的命令", runs, 20),
    part("已修改 / 写入过", edits, 20),
  ]
    .filter(Boolean)
    .join("\n\n");
  return out.length > maxChars ? out.slice(0, maxChars) + "\n…（已截断）" : out;
}

/**
 * 中间过程里的旁白（每轮工具前那段「我先去看 xxx」）收进「工作过程」，外面只留最后结论。
 * - 跑完：末尾那段只有文字、没有再跟工具的，当作结论展示；它前面的说明都折进过程。
 * - 运行中：还在调工具时的旁白一律收进过程（底部 FlowLive 已有实时状态）；写出结论段后再露出来。
 */
export function conclusionSegs(segs: FlowSeg[], running: boolean): FlowSeg[] {
  if (segs.length <= 1) return segs;

  let keep = -1;
  for (let i = segs.length - 1; i >= 0; i--) {
    if (segs[i].say?.trim() && !segs[i].items.length) {
      keep = i;
      break;
    }
  }
  // 跑完了但结论段也跟着工具（少见）：至少把最后一条有字的说明留在外面
  if (keep < 0 && !running) {
    for (let i = segs.length - 1; i >= 0; i--) {
      if (segs[i].say?.trim()) {
        keep = i;
        break;
      }
    }
  }

  const out: FlowSeg[] = [];
  let processAt = segs[0]?.at ?? 0;
  let processItems: FlowItem[] = [];
  const flushProcess = () => {
    if (!processItems.length) return;
    // 相邻两条思考重复（几乎同长且内容互相包含）的只留一条（say 转成的 think 与紧跟的真 think 撞车）；短结论不算
    const items: FlowItem[] = [];
    for (const it of processItems) {
      if (it.kind === "think") {
        const prev = items[items.length - 1];
        if (prev?.kind === "think" && sameThought(prev.text, it.text)) {
          const a = normThought(prev.text).length;
          const b = normThought(it.text).length;
          if (Math.min(a, b) >= Math.max(a, b) * 0.8) continue;
        }
      }
      items.push(it);
    }
    out.push({ at: processAt, items });
    processItems = [];
  };

  segs.forEach((s, i) => {
    if (i === keep) {
      flushProcess();
      out.push(s);
      processAt = s.at;
      return;
    }
    if (!processItems.length) processAt = s.at;
    if (s.say?.trim()) processItems.push({ kind: "think", at: s.at, text: s.say.trim() });
    for (const it of s.items) processItems.push(it);
  });
  flushProcess();
  return out.length ? out : segs;
}

/**
 * 「推进动作」的事件流只留简短进度：AI 最后写出来的整份产物会显示在左边，这里不再重复贴一遍。
 * - 跑完后：最后那段只有说明、没有后续步骤的文字就是产物本身，去掉；
 * - 太长的说明（多半是在写产物）：运行中写成「正在写全文，完成后在左侧看」；中间段的关键思考保留完整句子（到上限为止），没有整句才截短。
 */
export function briefSegs(segs: FlowSeg[], running: boolean, max = 160): FlowSeg[] {
  const out: FlowSeg[] = [];
  segs.forEach((s, k) => {
    if (!s.say) return void out.push(s);
    const trailing = k === segs.length - 1 && !s.items.length;
    if (trailing && !running) return;
    // 带标题的段基本是产物正文（外部 Agent 常把整份方案当消息流式吐出来）：不管供给方是谁都不往对话区贴，留着这段的工具过程
    if (/(^|\n)#{1,3}\s+\S/.test(s.say)) {
      if (trailing && running) out.push({ ...s, say: "正在写全文，完成后在左侧看" });
      else if (s.items.length) out.push({ ...s, say: undefined });
      return;
    }
    if (s.say.length <= max) return void out.push(s);
    // 中间段的长说明多半是关键思考：优先保留完整句子（到上限内的最后一个句号），别从半句话截断；实在没有整句才截 60 字
    const flat = s.say.replace(/\s+/g, " ").trim();
    const head = flat.slice(0, max);
    const end = Math.max(head.lastIndexOf("。"), head.lastIndexOf("！"), head.lastIndexOf("？"), head.lastIndexOf("；"));
    const say = trailing ? "正在写全文，完成后在左侧看" : end >= 40 ? head.slice(0, end + 1) : flat.slice(0, 60) + "…";
    out.push({ ...s, say });
  });
  return out;
}

/** 事件流里工具行的显示名（跟 Flowship 一样用短名：shell / read / write…） */
const TOOL_LABEL: Record<string, string> = { run_command: "shell", read_file: "read", write_file: "write", edit_file: "edit", list_dir: "ls", grep: "grep", glob: "glob", git_read: "git", git_write: "git", read_tool_output: "read", use_skill: "skill", ask_user: "ask", http_request: "http" };
export const toolLabel = (n: string) => TOOL_LABEL[n] ?? n;

/** 运行中的状态行：正在做什么 · 距上一次动静多久（如「正在分析 shell 的结果 · 8s」）；正在跑工具时把命令预览也带出来（toolRunning 供界面在久等时给提示） */
export function liveStatus(events: HarnessEvent[], times: number[] | undefined, startedAt: number | undefined): { text: string; since: number | undefined; detail?: string; toolRunning?: boolean } {
  const segs = buildFlow(events, times, startedAt ?? 0);
  const last = segs.at(-1);
  const it = last?.items.at(-1);
  const since = times?.at(-1) ?? startedAt;
  // 还没有任何说明 / 步骤：多半是在创建 Agent、等对方开始处理，直接说实话，别一律写「思考中」
  if (!last) {
    const st = [...events].reverse().find((e): e is Extract<HarnessEvent, { type: "agent_progress" }> => e.type === "agent_progress" && e.kind === "status");
    return { text: st ? st.line.replace(/\s+/g, " ").trim().slice(0, 60) : events.length ? "思考中…" : "准备中…", since };
  }
  if (!it) return { text: "思考中…", since };
  if (it.kind === "tool") {
    if (it.status === "running") {
      const arg = toolArgLine(it.name, it.arg ?? "");
      return { text: `正在执行 ${toolLabel(it.name)}`, since, toolRunning: true, ...(arg ? { detail: arg } : {}) };
    }
    return { text: `正在分析 ${toolLabel(it.name)} 的结果`, since };
  }
  if (it.kind === "think") {
    const s = it.text.replace(/\s+/g, " ").trim();
    // since 用这段思考的起始时间（界面据此显示「思考：… · 已持续多久」）：一直吐思考字时按最后事件时间算永远是 0 秒，看不出空转
    return { text: s ? `思考：${s.length > 50 ? "…" + s.slice(-50) : s}` : "思考中…", since: it.at || since };
  }
  if (it.kind === "error") return { text: "遇到错误…", since };
  return { text: it.text.slice(0, 60), since };
}
