/** 飞书消息卡片（处理中 / 答案卡是卡片 JSON 2.0，确认卡是经典 JSON 1.0；直接用 `im +messages-reply --msg-type interactive` 发、`PATCH /im/v1/messages/:id` 改） */

import type { CardMeta } from "./stream";

type Template = "blue" | "green" | "orange" | "red" | "grey";

const clip = (s: string, n = 3500) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

function card(title: string, template: Template, elements: unknown[]): string {
  return JSON.stringify({
    config: { wide_screen_mode: true, update_multi: true },
    header: { template, title: { tag: "plain_text", content: title } },
    elements,
  });
}

/** 卡片里的小段文字：去掉会被当成标签的尖括号、换行压成空格、超长截断 */
const oneLine = (s: string, n: number) => {
  const t = s.replace(/[<>]/g, " ").replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
};

/** 3m36s / 42s */
export function fmtDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(s / 60);
  return m > 0 ? `${m}m${s % 60}s` : `${s}s`;
}

/**
 * 处理过程 / 最终答案卡（卡片 JSON 2.0，因为折叠面板和 markdown 表格只有 2.0 支持）：
 * - 标题 = 任务名，副标题 = 状态；进行中蓝色「处理中…」，做完变绿「已完成」，没做完（失败 / 中断）变红「未完成」
 * - 先引用一行被问的问题，再是折叠的「思考 N · 工具 N · ⏳ 正在跑的那一步」（进行中展开看实时进度，做完自动收起）
 * - 然后是正文（markdown：表格、行内代码、列表都能渲染）
 * - 底部一行小字：模型 · 运行中... / 已完成 · 耗时（进行中也显示，随每次刷新往前走）
 */
export function progressCard(text: string, done = false, failed = false, meta: CardMeta = {}): string {
  const state = failed ? "未完成" : done ? "已完成" : "处理中…";
  const template: Template = failed ? "red" : done ? "green" : "blue";
  const finished = done || failed;
  const md = (content: string, extra: Record<string, unknown> = {}) => ({ tag: "markdown", content, ...extra });
  const title = meta.title ? oneLine(meta.title, 40) : "";
  const elements: unknown[] = [];

  if (meta.question?.trim()) elements.push(md(`<font color='grey'>💬 ${oneLine(meta.question, 200)}</font>`));

  const tools = meta.tools ?? [];
  const n = meta.toolCount ?? tools.length;
  const thinks = meta.thinkCount ?? 0;
  if (n > 0 || thinks > 0) {
    const hidden = n - tools.filter(t => t.startsWith("🔧")).length;
    const lines = tools.map(t => `\`${t.replace(/[`<>]/g, "'")}\``);
    if (hidden > 0 && tools.length > 0) lines.unshift(`<font color='grey'>（更早的 ${hidden} 次调用已省略）</font>`);
    // 折叠面板的标题：思考 13 · 工具 19 · ⏳ 正在跑的那一步（做完不带最后一项）
    const head = [thinks > 0 ? `思考 ${thinks}` : "", n > 0 ? `工具 ${n}` : "", !finished && meta.current ? `⏳ ${oneLine(meta.current, 60)}` : ""].filter(Boolean).join(" · ");
    elements.push({
      tag: "collapsible_panel",
      expanded: !finished,
      header: { title: md(`<font color='grey'>${head}</font>`) },
      border: { color: "grey", corner_radius: "6px" },
      vertical_spacing: "4px",
      padding: "4px 8px 4px 8px",
      elements: [md(lines.join("\n") || "…")],
    });
  }

  // 做完 / 失败：开头 @ 提问人（卡片是「改」出来的，编辑不会推送；默认也不再另发提醒，想要手机提醒就在配置里写 doneNotice: true）
  const atIds = [...(meta.ats ?? []), ...(meta.at ? [meta.at] : [])].filter((v, i, a) => /^(ou|cli)_[A-Za-z0-9]+$/.test(v) && a.indexOf(v) === i);
  const at = finished && atIds.length ? atIds.map(v => `<at id=${v}></at>`).join(" ") + " " : "";
  elements.push(md(at + (clip(text) || "…")));

  // 没做完（失败 / 中断 / 步数用完）：给一个「重试 / 继续」按钮，不用再打字重发
  if (failed && meta.retry?.token) {
    const label = oneLine(meta.retry.label, 8) || "重试";
    elements.push({
      tag: "button",
      text: { tag: "plain_text", content: `🔄 ${label}` },
      type: "primary",
      size: "small",
      behaviors: [{ type: "callback", value: { k: "mh-retry", t: meta.retry.token } satisfies RetryCardValue }],
    });
  }

  // 底部一行小字：模型 · 状态 · 耗时。进行中也显示（耗时随每次刷新往前走），做完 / 失败时给出结论
  if (!finished || meta.ms !== undefined || meta.model) {
    const grey = (s: string) => `<font color='grey'>${s}</font>`;
    const status = failed ? "<font color='red'>未完成</font>" : done ? "<font color='green'>已完成</font>" : "<font color='green'>运行中...</font>";
    const foot = [meta.model ? grey(oneLine(meta.model, 60)) : "", status, grey(`耗时 ${fmtDuration(meta.ms ?? 0)}`)].filter(Boolean).join(grey(" · "));
    elements.push(md(foot, { text_size: "notation" }));
  }

  return JSON.stringify({
    schema: "2.0",
    config: { update_multi: true },
    header: {
      template,
      title: { tag: "plain_text", content: title || state },
      ...(title ? { subtitle: { tag: "plain_text", content: state } } : {}),
    },
    body: { elements },
  });
}

export interface RetryCardValue {
  k: "mh-retry";
  t: string;
}

export interface ApprovalCardValue {
  k: "mh-approval";
  t: string;
  v: "yes" | "no";
}

/** 需要群主确认的动作：两个按钮（点了由 card.action.trigger 回传），也可以直接回复「确认 / 取消」 */
export function approvalCard(prompt: string, token: string): string {
  const btn = (label: string, v: "yes" | "no", type: "primary" | "danger" | "default"): unknown => ({
    tag: "button",
    text: { tag: "plain_text", content: label },
    type,
    value: { k: "mh-approval", t: token, v } satisfies ApprovalCardValue,
  });
  return card("需要你确认", "orange", [
    { tag: "markdown", content: clip(prompt.replace(/\n*回复「确认」[^\n]*$/, ""), 2500) },
    { tag: "action", actions: [btn("确认执行", "yes", "primary"), btn("取消", "no", "danger")] },
    { tag: "note", elements: [{ tag: "plain_text", content: "也可以直接回复「确认」或「取消」；2 分钟没回复按取消" }] },
  ]);
}

/** 确认结果：按钮去掉，换成结论 */
export function approvalDoneCard(prompt: string, verdict: "yes" | "no" | "timeout", by?: string): string {
  const label = verdict === "yes" ? "✅ 已确认，继续执行" : verdict === "no" ? "🚫 已取消" : "⏱ 超时未回复，按取消处理";
  return card(verdict === "yes" ? "已确认" : "已取消", verdict === "yes" ? "green" : "grey", [
    { tag: "markdown", content: clip(prompt.replace(/\n*回复「确认」[^\n]*$/, ""), 2500) },
    { tag: "markdown", content: `${label}${by ? `（${by}）` : ""}` },
  ]);
}

export interface AskCardValue {
  k: "mh-ask";
  t: string;
  /** 选项序号（从 0 起）或 skip */
  v: number | "skip";
}

/** 选项字母：0→A、1→B…（卡片按钮只显示字母，详细说明写在正文列表里） */
export const optLetter = (i: number) => String.fromCharCode(65 + (i % 26));

/** AI 要主人拍板的单选题：正文列 A/B/C 说明，按钮只放短字母 + 跳过（长按钮在飞书里难点） */
export function askCard(q: { question: string; options?: string[]; allowText?: boolean }, index: number, total: number, token: string): string {
  const opts = (q.options ?? []).slice(0, 8);
  const btn = (label: string, v: number | "skip", type: "primary" | "default"): unknown => ({
    tag: "button",
    text: { tag: "plain_text", content: oneLine(label, 8) || "?" },
    type,
    value: { k: "mh-ask", t: token, v } satisfies AskCardValue,
  });
  const qText = clip(q.question.replace(/[<>]/g, " "), 1200);
  const list = opts.map((o, i) => `**${optLetter(i)}.** ${oneLine(o, 200)}`).join("\n");
  const body = list ? `${qText}\n\n${list}` : qText;
  return card(`需要你决定${total > 1 ? `（${index + 1}/${total}）` : ""}`, "orange", [
    { tag: "markdown", content: body },
    {
      tag: "action",
      actions: [...opts.map((_, i) => btn(optLetter(i), i, i === 0 ? "primary" : "default")), btn("跳过", "skip", "default")],
    },
    {
      tag: "note",
      elements: [
        {
          tag: "plain_text",
          content: `点上面的字母选一项${q.allowText !== false ? "，或直接回复字母 / 你的想法" : "，或直接回复字母"}；「跳过」= 让我自己判断；10 分钟没回复按跳过`,
        },
      ],
    },
  ]);
}

/** 回答之后：按钮去掉，换成结论 */
export function askDoneCard(question: string, result: string, by?: string): string {
  const skipped = /跳过|超时|中断|取消|结束/.test(result);
  return card(skipped ? "已跳过" : "已回答", skipped ? "grey" : "green", [
    { tag: "markdown", content: clip(question.replace(/[<>]/g, " "), 1500) },
    { tag: "markdown", content: `${result}${by ? `（${by}）` : ""}` },
  ]);
}

export interface CardAction {
  operator: string;
  messageId: string;
  chatId?: string;
  value: any;
}

const str = (...v: unknown[]) => v.find((x): x is string => typeof x === "string" && !!x);

/** 解析 `card.action.trigger` 事件（lark-cli 输出的字段名不固定，几种写法都认） */
export function parseCardAction(ev: any): CardAction | undefined {
  if (!ev || typeof ev !== "object") return undefined;
  const e = ev.event && typeof ev.event === "object" ? ev.event : undefined;
  const ctx = e?.context && typeof e.context === "object" ? e.context : undefined;
  const op = (ev.operator && typeof ev.operator === "object" ? ev.operator : undefined) ?? (e?.operator && typeof e.operator === "object" ? e.operator : undefined);
  const operator = str(ev.operator_id, ev.operatorOpenId, op?.open_id, op?.operator_id, op?.user_id);
  const act = (ev.action && typeof ev.action === "object" ? ev.action : undefined) ?? (e?.action && typeof e.action === "object" ? e.action : undefined);
  let value: unknown = "action_value" in ev ? ev.action_value : "actionValue" in ev ? ev.actionValue : act?.value;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      /* 不是 JSON 就原样 */
    }
  }
  if (!operator || value == null || value === "") return undefined;
  return {
    operator,
    messageId: str(ev.message_id, ev.open_message_id, ctx?.open_message_id, e?.message_id) ?? "",
    chatId: str(ev.chat_id, ev.open_chat_id, e?.chat_id, e?.open_chat_id, ctx?.open_chat_id),
    value,
  };
}
