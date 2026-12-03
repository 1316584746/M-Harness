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
      const answers = [...t.matchAll(new RegExp(`"question"\\s*:\\s*${JSTR}[^{}]*?"answer"\\s*:\\s*${JSTR}`, "g"))].map(m => ({ question: unq(m[1]), answer: unq(m[2]) }));
      if (answers.length) result = { answered: true, answers };
      else if (/"answered"\s*:\s*false/.test(t)) result = { answered: false };
    }
  }
  return { asked, result };
}
