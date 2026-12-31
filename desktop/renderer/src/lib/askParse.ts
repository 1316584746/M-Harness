export type AskResult = { answered?: boolean; answers?: Array<{ question?: string; answer?: string }> };

const tryJson = (s: string): unknown => {
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
};
const JSTR = String.raw`"((?:[^"\\]|\\.)*)"`;
const unq = (s: string) => (tryJson(`"${s}"`) as string | undefined) ?? s;

/**
 * 从工具的参数和结果里取出「问了什么 / 答了什么」。
 * 自带对话里是完整对象；任务事件流里来自外部 Agent，参数和结果都是被截断过的文本（甚至整段被转义成字符串），解析不了就用正则尽量抠出来。
 */
export function parseAsked(args: unknown, output?: string): { asked: string[]; result?: AskResult } {
  let a: unknown = args;
  if (typeof a === "string") a = tryJson(a);
  // Cursor Agent 调的是别的 MCP 服务里的同名 ask_user：参数被包了一层 {providerIdentifier, toolName, args:{questions}}
  const inner = (a as { args?: unknown } | undefined)?.args;
  if (inner && typeof inner === "object") a = inner;
  let asked = ((a as { questions?: Array<{ question?: string }> } | undefined)?.questions ?? []).map(q => String(q?.question ?? ""));
  if (!asked.length && typeof args === "string") asked = [...args.replace(/\\"/g, '"').matchAll(new RegExp(`"question"\\s*:\\s*${JSTR}`, "g"))].map(m => unq(m[1]));

  let result = output ? (tryJson(output) as AskResult | undefined) : undefined;
  if (!result?.answers && output) {
    // 结果被包了一层（content[].text）时先剥出来
    // 外部 MCP 的结果还会再包 {status, value:{content:[{text:{text:"…"}}]}}
    const o = tryJson(output) as { content?: Array<{ text?: unknown }>; value?: { content?: Array<{ text?: unknown }> } } | undefined;
    const t0 = (o?.content ?? o?.value?.content)?.[0]?.text;
    const inner = typeof t0 === "string" ? t0 : typeof (t0 as { text?: unknown } | undefined)?.text === "string" ? ((t0 as { text: string }).text) : undefined;
    const r2 = typeof inner === "string" ? (tryJson(inner) as AskResult | undefined) : undefined;
    if (r2?.answers) result = r2;
    else {
      const t = /\\"question\\"/.test(output) ? output.replace(/\\"/g, '"') : output;
      // 按序配对提取（不再要求一整对正则命中）：问题和回答在每条里同序出现，分别抠出来按下标配对，
      // 一条的字段里带花括号/引号也不会把整条吞掉丢弃
      const qs = [...t.matchAll(new RegExp(`"question"\\s*:\\s*${JSTR}`, "g"))].map(m => unq(m[1]));
      const answers = [...t.matchAll(new RegExp(`"answer"\\s*:\\s*${JSTR}`, "g"))].map(m => unq(m[1]));
      // 尾部被截断的最后一条回答（字符串没收尾、可能以 … 结尾）：能抠多少算多少。
      // 整条丢掉会让记录卡少一条、与实际回答数对不上（2026-12-31 实证：第二条自定义回答被丢弃）
      const tail = /"answer"\s*:\s*"((?:[^"\\]|\\.)*)$/.exec(t.replace(/…$/, ""));
      if (tail && answers.length < qs.length) {
        const raw = tail[1].replace(/(\\u[0-9a-fA-F]{0,3}|\\|\\")$/, "");
        if (raw) answers.push(unq(raw));
      }
      const paired = qs.map((question, i) => ({ question, answer: answers[i] ?? "" }));
      if (paired.some(a => a.answer)) result = { answered: true, answers: paired };
      else if (/"answered"\s*:\s*false/.test(t)) result = { answered: false };
    }
  }
  return { asked, result };
}
