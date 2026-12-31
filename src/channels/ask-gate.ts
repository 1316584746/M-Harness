/**
 * 在飞书里替桌面端的「提问弹窗」：AI 做到一半遇到要机器人主人拍板的事（ask_user），就在对话里把问题发出来，
 * 主人点卡片上的选项按钮、或直接回复编号 / 文字都行；一次问几个就按顺序一个一个问。
 * 10 分钟没人回答 / 主人回「跳过」/ 被 /stop 中断，都按「跳过」处理，AI 自己做合理假设继续。
 */

import type { AskAnswer, AskQuestion } from "../core/types";
import { optLetter } from "./cards";

/** 提问的卡片形式：open 发出带按钮的卡片，返回「把卡片改成结论」的函数；发不出来返回 undefined（退回文字提问） */
export interface AskCardIO {
  open(token: string, q: AskQuestion, index: number, total: number): Promise<((result: string, by?: string) => void) | undefined>;
}

export type AskReply = { skip: true } | { answer: AskAnswer } | { invalid: string };

const SKIP = /^(跳过|skip|不回答|先跳过)[!！。.\s]*$/i;
const LETTERS = /^[A-Za-z]([\s,，、;；]+[A-Za-z])*$/;
const NUMBERS = /^\d{1,2}([\s,，、;；]+\d{1,2})*$/;

/** 把主人回复的一句话解析成答案：字母（A / A,C）、编号（1 / 1,3）、选项原文、或自己写的话 */
export function parseAskReply(q: AskQuestion, raw: string): AskReply {
  const t = raw.trim();
  if (!t) return { invalid: "没看到内容，再回复一次吧。" };
  if (SKIP.test(t)) return { skip: true };
  const opts = q.options ?? [];
  if (opts.length) {
    // A / B,C / 选A（卡片按钮也是字母）
    const letterOnly = t.replace(/^(?:选|选项)\s*/i, "").trim();
    if (LETTERS.test(letterOnly)) {
      const idx = [...new Set(letterOnly.split(/[\s,，、;；]+/).map(s => s.toUpperCase().charCodeAt(0) - 65))];
      const bad = idx.find(i => i < 0 || i >= opts.length);
      if (bad !== undefined) {
        const last = optLetter(opts.length - 1);
        return { invalid: `没有「${String.fromCharCode(65 + bad)}」项，选项是 A~${last}。再回复一次吧。` };
      }
      const picked = (q.multiple ? idx : idx.slice(0, 1)).map(i => opts[i]);
      return { answer: { id: q.id, question: q.question, picked } };
    }
    // 兼容旧的数字回复 1 / 1,3
    if (NUMBERS.test(t)) {
      const idx = [...new Set(t.split(/[\s,，、;；]+/).map(Number))];
      const bad = idx.find(i => i < 1 || i > opts.length);
      if (bad !== undefined) return { invalid: `没有第 ${bad} 项，选项是 1~${opts.length}（或 A~${optLetter(opts.length - 1)}）。再回复一次吧。` };
      const picked = (q.multiple ? idx : idx.slice(0, 1)).map(i => opts[i - 1]);
      return { answer: { id: q.id, question: q.question, picked } };
    }
    const hit = opts.find(o => o === t);
    if (hit) return { answer: { id: q.id, question: q.question, picked: [hit] } };
  }
  if (q.allowText !== false) return { answer: { id: q.id, question: q.question, picked: [], text: t } };
  const last = opts.length ? optLetter(opts.length - 1) : "?";
  return { invalid: `请回复选项字母（A~${last}）${q.multiple ? "，多选用逗号隔开" : ""}。` };
}

/** 文字形式的提问（卡片发不出来 / 多选 / 没有选项时用）：选项用 A/B/C，和卡片一致 */
export function askText(q: AskQuestion, index: number, total: number): string {
  const opts = q.options ?? [];
  const head = `❓ **需要你决定${total > 1 ? `（${index + 1}/${total}）` : ""}**\n${q.question}`;
  const list = opts.length ? `\n\n${opts.map((o, i) => `${optLetter(i)}. ${o}`).join("\n")}` : "";
  const how = opts.length
    ? `\n\n回复字母（如 A）${q.multiple ? "，多选如 A,C" : ""}${q.allowText !== false ? "，或直接写你的想法" : ""}；回复「跳过」让我自己判断。`
    : "\n\n直接回复你的想法；回复「跳过」让我自己判断。";
  return head + list + how + "\n（10 分钟没回复按跳过）";
}

/** 一个选项被选中后给卡片看的结论 */
export function pickedLabel(a: AskAnswer): string {
  return [...a.picked, ...(a.text ? [a.text] : [])].join("；") || "（空）";
}

interface Pending {
  owner: string;
  token: string;
  q: AskQuestion;
  send: (text: string) => Promise<void>;
  finish: (a: AskAnswer | null, note: string, by?: string) => void;
}

let seq = 0;

/** 一个会话同一时间只挂一个待回答的问题 */
export class AskGate {
  private pending = new Map<string, Pending>();

  constructor(private timeoutMs = 10 * 60_000) {}

  has(conv: string): boolean {
    return this.pending.has(conv);
  }

  /** 依次问完所有问题；任何一个被跳过 / 超时 / 中断，整体返回 null（AI 按「用户跳过」处理） */
  async ask(
    conv: string,
    owner: string,
    questions: AskQuestion[],
    io: { send: (text: string) => Promise<void>; card?: AskCardIO },
    signal: AbortSignal,
  ): Promise<AskAnswer[] | null> {
    const out: AskAnswer[] = [];
    for (let i = 0; i < questions.length; i++) {
      if (signal.aborted) return null;
      const a = await this.askOne(conv, owner, questions[i], i, questions.length, io, signal);
      if (!a) return null;
      out.push(a);
    }
    return out;
  }

  private askOne(conv: string, owner: string, q: AskQuestion, i: number, n: number, io: { send: (t: string) => Promise<void>; card?: AskCardIO }, signal: AbortSignal): Promise<AskAnswer | null> {
    this.cancel(conv); // 前一个还没回的，作废
    return new Promise<AskAnswer | null>(resolve => {
      const token = `q${Date.now().toString(36)}${++seq}`;
      let settle: ((result: string, by?: string) => void) | undefined;
      let timer: NodeJS.Timeout | undefined;
      const p: Pending = {
        owner,
        token,
        q,
        send: io.send,
        finish: (a, note, by) => {
          if (this.pending.get(conv) !== p) return;
          if (timer) clearTimeout(timer);
          signal.removeEventListener("abort", onAbort);
          this.pending.delete(conv);
          try {
            settle?.(note, by);
          } catch {
            /* 改卡片失败不影响结果 */
          }
          resolve(a);
        },
      };
      const onAbort = () => p.finish(null, "已中断");
      signal.addEventListener("abort", onAbort, { once: true });
      timer = setTimeout(() => {
        const hadCard = !!settle;
        p.finish(null, "⏱ 超时未回答，按跳过处理");
        if (!hadCard) void io.send("⏱ 10 分钟没收到回答，我按自己的判断继续。").catch(() => {}); // 通知类失败不能打断主流程，失败下次再发
      }, this.timeoutMs);
      this.pending.set(conv, p);

      const text = () =>
        void io.send(askText(q, i, n)).catch(() => {
          // 问题都发不出去，主人根本看不到：别干等
          p.finish(null, "没能发出提问");
        });
      // 卡片按钮只用在「单选且有选项」的问题上；多选 / 纯文字题直接用文字问
      if (!io.card || q.multiple || !q.options?.length) return text();
      io.card
        .open(token, q, i, n)
        .then(s => {
          if (this.pending.get(conv) !== p) return s?.("已结束");
          if (s) settle = s;
          else text();
        })
        .catch(() => this.pending.get(conv) === p && text());
    });
  }

  /**
   * 收到消息时先问一下：它是不是对待回答问题的回复？是就吃掉（返回 true，不再当成新的提问）。
   * 只有被问的人（机器人主人）说的话算数；斜杠指令（/stop 等）不算答案。
   */
  tryAnswer(conv: string, sender: string, text: string): boolean {
    const p = this.pending.get(conv);
    if (!p || sender !== p.owner || text.trim().startsWith("/")) return false;
    const r = parseAskReply(p.q, text);
    if ("invalid" in r) {
      void p.send(r.invalid).catch(() => {}); // 通知类失败不能打断主流程，失败下次再发
      return true;
    }
    if ("skip" in r) p.finish(null, "⏭ 已跳过");
    else p.finish(r.answer, `✅ 你的回答：${pickedLabel(r.answer)}`);
    return true;
  }

  /** 点了卡片上的按钮：value = 选项序号（从 0 起）或 "skip"；只认被问的人，token 对不上（已过期 / 已处理）返回 false */
  resolveToken(token: string, operator: string, value: number | "skip"): boolean {
    for (const p of this.pending.values()) {
      if (p.token !== token) continue;
      if (p.owner !== operator) return false;
      if (value === "skip") return p.finish(null, "⏭ 已跳过", undefined), true;
      const opt = p.q.options?.[value];
      if (opt === undefined) return false;
      p.finish({ id: p.q.id, question: p.q.question, picked: [opt] }, `✅ 你选了：${opt}`);
      return true;
    }
    return false;
  }

  /** 作废待回答的问题（按跳过处理） */
  cancel(conv: string): void {
    this.pending.get(conv)?.finish(null, "已取消");
  }
}
