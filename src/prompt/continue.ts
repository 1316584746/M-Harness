import type { HarnessEvent, Msg } from "../core/types";

/**
 * 用户只说一句「继续」：意思是接着上一轮没做完的事往下做。
 * 模型只看到「继续」两个字时，经常不知道该干什么，开始乱输出。所以这里把「上一轮做到哪了」整理成一段明确的指令，
 * 连同这句话一起发给模型：机器人（飞书）和桌面端的对话框共用。
 */

/** 上一轮的情况 */
export interface LastRun {
  /** 用户当时的要求 */
  question: string;
  /** done = 正常答完；max_steps = 步数 / 重复调用被截断；aborted = 被中断；error = 失败 */
  status: "done" | "max_steps" | "aborted" | "error" | "running" | "unknown";
  /** 失败 / 截断的原因 */
  error?: string;
  /** 它最后说的话（最终答案 / 截断时的总结） */
  text?: string;
  /** 停下前最近做过的工具调用（每条一行，最旧的在前） */
  tools: string[];
}

const SEP = String.raw`[\s,，、:：]*`;
const WORD = String.raw`(?:请)?(?:继续|接着)(?:做|来|干|执行|吧|上面的|刚才的|上一步|上次的)?`;
const WHOLE = new RegExp(`^${WORD}[\\s,，。.!！~～吧呀啊哦]*$|^(?:go on|continue|keep going)[\\s.!]*$`, "i");
const WITH_EXTRA = new RegExp(`^${WORD}${SEP}(?:[,，、:：]|\\s)${SEP}(.{1,500})$`, "is");

/** 这句话是不是「继续」：整句就是继续（继续 / 继续吧 / 接着做 / go on…），或「继续，再把支付也查一下」这种带补充的 */
export function parseContinue(text: string): { extra: string } | undefined {
  const t = text.trim();
  if (!t || t.length > 520) return undefined;
  if (WHOLE.test(t)) return { extra: "" };
  const m = WITH_EXTRA.exec(t);
  return m ? { extra: m[1].trim() } : undefined;
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) + "…（已截断）" : s);
const oneLine = (s: string, n: number) => clip(s.replace(/\s+/g, " ").trim(), n);

const argText = (a: unknown): string => {
  try {
    const s = typeof a === "string" ? a : JSON.stringify(a);
    return oneLine(s ?? "", 80);
  } catch {
    return "";
  }
};

/** 最近的几次工具调用（只留最近 N 条） */
const KEEP_TOOLS = 10;

/** 自带循环的模型：从这一轮结束时的完整会话里取最近的工具调用 */
export function toolLinesFromMessages(messages: Msg[]): string[] {
  const out: string[] = [];
  for (const m of messages) for (const c of m.toolCalls ?? []) out.push(`${c.name} ${argText(c.args)}`.trim());
  return out.slice(-KEEP_TOOLS);
}

/** 桌面端对话：从这一轮的事件里取最近的工具调用（自带循环的 tool_call，和外部 Agent 的「🔧 名字 参数」行） */
export function toolLinesFromEvents(events: HarnessEvent[]): string[] {
  const out: string[] = [];
  for (const e of events) {
    if (e.type === "tool_call") out.push(`${e.name} ${argText(e.args)}`.trim());
    else if (e.type === "agent_progress" && e.kind === "tool" && e.line.trim().startsWith("🔧")) out.push(oneLine(e.line.replace(/^\s*🔧\s*/, ""), 120));
  }
  return out.slice(-KEEP_TOOLS);
}

/** 桌面端对话：从对话记录里整理出上一轮的情况；还没跑过 / 上一轮还在跑返回 undefined */
export function lastRunFromTurns(
  turns: Array<{ role: "user" | "assistant"; text: string; events?: HarnessEvent[]; status?: "running" | "done" | "error" | "aborted"; provider?: string }>,
): LastRun | undefined {
  for (let i = turns.length - 1; i >= 1; i--) {
    const a = turns[i];
    // 飞书群里别人问的那种记录（不是这个对话自己跑的）不算
    if (a.role !== "assistant" || a.provider === "飞书群" || !a.status || a.status === "running") continue;
    const u = turns[i - 1];
    if (u.role !== "user") continue;
    const events = a.events ?? [];
    const done = [...events].reverse().find((e): e is Extract<HarnessEvent, { type: "done" }> => e.type === "done");
    const status: LastRun["status"] = done?.reason === "max_steps" ? "max_steps" : a.status === "done" ? "done" : a.status === "aborted" ? "aborted" : "error";
    const progress = (kind: string) => {
      const e = [...events].reverse().find(x => x.type === "agent_progress" && x.kind === kind);
      return e && e.type === "agent_progress" ? e.line : undefined;
    };
    const err = done?.error ?? progress("error");
    const said = a.text?.trim() ? a.text : progress("text");
    return {
      question: u.text,
      status,
      ...(err ? { error: err } : {}),
      ...(said ? { text: said } : {}),
      tools: toolLinesFromEvents(events),
    };
  }
  return undefined;
}

const HOW = [
  "怎么做：",
  "1. 先对照上面的情况和之前的对话，弄清楚做到哪一步了、还差什么；不要从头再来，不要重复已经做完的步骤和已经得出的结论。",
  "2. 直接接着做没完成的部分，做完给出完整的最终结果——要把前面已经得到的结论一并写进来（用户看不到你上一轮的中间过程）。",
  "3. 不要反问「继续什么」，也不要解释「继续」是什么意思；只有真的缺少只有用户才知道的信息时才问，一次问完。",
];

const STATUS_TEXT: Record<LastRun["status"], string> = {
  done: "已经答完了",
  max_steps: "没做完：步数用完 / 卡在重复调用，被截断了",
  aborted: "被用户中断了",
  error: "失败了",
  running: "还在运行",
  unknown: "不清楚",
};

/**
 * 给「继续」补上上一轮的情况，返回要放在用户这句话前面的一段（以空行结尾）。
 * extra：用户在「继续」后面补充的话（比如「继续，再把支付也查一下」），按它调整接着做的方向。
 */
export function continuePrompt(last: LastRun | undefined, extra = ""): string {
  const head = "【用户让你继续】用户发来的是「继续」：意思是接着上一轮没做完的事往下做。这不是一个新问题。";
  if (!last) {
    return [head, "但这个对话里没有找到上一轮的记录。请用一句话告诉用户目前没有可以继续的事，并问他想做什么；不要编造做过的事。", ...(extra ? [`（用户还补充了：${extra}——如果这句话本身是个明确的要求，就直接按它做。）`] : []), "", ""].join("\n");
  }
  const facts = [
    "上一轮的情况（系统记录，是事实依据）：",
    `- 用户当时的要求：${oneLine(last.question, 600)}`,
    `- 结束方式：${STATUS_TEXT[last.status]}${last.error ? `（${oneLine(last.error, 300)}）` : ""}`,
    ...(last.tools.length ? [`- 停下前最近做过的操作：\n${last.tools.map(t => `  · ${t}`).join("\n")}`] : []),
    ...(last.text?.trim() ? [`- 你停下前最后说的：\n${clip(last.text.trim(), 1500).replace(/^/gm, "  ")}`] : []),
  ];
  const how =
    last.status === "done"
      ? [
          "上一轮其实已经答完了。用户说「继续」，多半是想在这个结果上再往下做（补充、深入、落地）。",
          "请根据上一轮的结果判断最自然的下一步并直接做；判断不出来时，用一两句话说明上一轮已经做完了什么，再给 2~3 个具体可选的下一步让用户选，不要长篇复述上一轮的内容。",
        ]
      : [
          ...HOW,
          ...(last.status === "error" || last.status === "aborted" ? ["4. 上一轮是失败 / 中断的：先想清楚停在哪、为什么，避开同样的问题，不要原样再试一遍会失败的那个操作。"] : []),
          ...(last.status === "max_steps" ? ["4. 上一轮是被截断的：这次要抓重点、少绕路，尽快把结论做出来；不要再反复调用同一个工具。"] : []),
        ];
  return [head, ...facts, ...how, ...(extra ? ["", `用户在「继续」后面补充了：${extra}`, "按这个补充调整接着做的方向（和上面冲突时以用户补充的为准）。"] : []), "", ""].join("\n");
}
