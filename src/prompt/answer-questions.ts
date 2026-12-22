/**
 * 用户一句话里可能同时问了好几件事。先拆开，再要求模型逐条回答，避免只答其中一个。
 * 前后端共用这一份判断：桌面端决定「要不要先回答、不要立刻写产物」也用它，避免两边标准不一致。
 */

const ASK = /[？?]|是啥|是什么|什么意思|为什么|为啥|怎么|如何|吗|呢|能否|可否|要不要|是否|能不能|可不可以|对不对|有没有|是不是|会不会|需不需要|哪些|哪个/;

/** 一段文字里有没有在提问（句中或句末都算，不依赖问号）。 */
export function looksLikeQuestion(text: string): boolean {
  return ASK.test(text);
}

/** 编号列表的序号点：行首或标点/空白后才算序号；`5.1` 这类小数要避开——首个序号点后紧跟数字、且序号不是期望的下一个时不算。 */
function splitNumbered(line: string): string[] {
  const re = /(?:^|(?<=[\s，；。？、]))(\d{1,3})([\.、．)）])/g;
  const cuts: Array<{ start: number; end: number; num: number }> = [];
  let expected: number | undefined;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line))) {
    const num = Number(m[1]);
    const sep = m[2];
    const end = m.index + m[0].length;
    if (num > 99) continue;
    // 小数点后紧跟数字：只认连续编号的下一项（如列表里的 `2.65天…`），否则当小数跳过
    if ((sep === "." || sep === "．") && /\d/.test(line[end] ?? "") && num !== expected) continue;
    if (expected !== undefined && num !== expected) continue;
    cuts.push({ start: m.index, end, num });
    expected = num + 1;
  }
  if (!cuts.length) return [line];
  const parts: string[] = [];
  for (let i = 0; i < cuts.length; i++) {
    const from = i === 0 ? cuts[i].end : cuts[i].end;
    const to = i + 1 < cuts.length ? cuts[i + 1].start : line.length;
    parts.push(line.slice(from, to));
  }
  // 序号前的正文（改稿口令写在编号前面时）也要保留判断：单独成段
  const head = line.slice(0, cuts[0].start).trim();
  return head ? [head, ...parts] : parts;
}

function cleanPiece(s: string): string {
  return s
    .replace(/^[\s\-•·*]+/, "")
    .replace(/^\d{1,3}[\.、．)）]\s+/, "")
    .replace(/^\d{1,3}[\.、．)）](?=[^\d\s])/, "")
    .replace(/[？?\s]+$/g, "")
    .replace(/[。；;，,、]+$/g, "")
    .trim();
}

/** 从用户原话里拆出各个问题，保持原顺序、去掉重复。只收带问句词/问号的片段，改稿口令片段不算问题。 */
export function splitUserQuestions(text: string): string[] {
  const raw = text.replace(/\r/g, "\n").trim();
  if (!raw) return [];

  const pieces: string[] = [];
  for (const line of raw.split(/\n+/).map(s => s.trim()).filter(Boolean)) {
    for (const part of splitNumbered(line)) {
      const body = part.trim();
      if (!body) continue;
      // 先按问号切，再按顿号/逗号/分号/句号切无标点多问；数字中间的逗号不切
      const bits = body.split(/(?<=[？?])/);
      for (const bit of bits) {
        for (const seg of bit.split(/(?<![0-9])[、，；。](?![0-9])/)) {
          const q = cleanPiece(seg);
          if (q && ASK.test(seg)) pieces.push(q);
        }
      }
    }
  }

  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of pieces) {
    if (seen.has(p)) continue;
    seen.add(p);
    out.push(p);
  }
  return out.slice(0, 12);
}

/** 这句话里有没有提问：拆出的片段非空即算。前后端统一走这里。 */
export function asksQuestion(text: string): boolean {
  return splitUserQuestions(text).length > 0;
}

/** 拆出两个及以上问题时，附给模型的逐条回答要求。不足两个问题返回空。超长文本（多半是整段模板/粘贴）不拆，避免把模板里的问句当成用户的问题清单。 */
export function multiQuestionPrompt(text: string): string | undefined {
  if (text.length > 2000) return undefined;
  const qs = splitUserQuestions(text);
  if (qs.length < 2) return undefined;
  return [
    `【逐条回答】用户这一句里有 ${qs.length} 个问题——先自行拆开、分别查清，像跟人对话一样逐个答清楚：每个问题都要回答，不能只答其中一个，也不能合成一句带过。`,
    ...qs.map((q, i) => `${i + 1}. ${q}`),
  ].join("\n");
}
