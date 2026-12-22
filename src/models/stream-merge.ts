/**
 * 流式片段可能是增量，也可能是「到目前为止的全文快照」。
 * 快照若按增量首尾相接，同一段话会在界面上重复贴好几遍。
 */
export class StreamMerge {
  text = "";

  /** 吃进一段，返回界面该追加的增量；已经有过的内容返回空串 */
  take(chunk: string): string {
    if (!chunk) return "";
    if (!this.text) {
      this.text = chunk;
      return chunk;
    }
    // 快照变长：只把新增的尾巴交出去
    if (chunk.startsWith(this.text)) {
      const delta = chunk.slice(this.text.length);
      this.text = chunk;
      return delta;
    }
    // 更短或相同的快照：内容已经在了
    if (this.text.startsWith(chunk) && chunk.trim().length >= 8) return "";
    // 同一段整段又贴了一次
    if (chunk.length >= 24 && this.text.endsWith(chunk)) return "";
    this.text += chunk;
    return chunk;
  }

  reset(): void {
    this.text = "";
  }
}

function normReply(s: string): string {
  return s.replace(/\s+/g, "").replace(/[，。！？；、,.!?;:："'`「」『』（）()]/g, "");
}

function bigrams(s: string): Map<string, number> {
  const m = new Map<string, number>();
  for (let i = 0; i < s.length - 1; i++) {
    const g = s.slice(i, i + 2);
    m.set(g, (m.get(g) ?? 0) + 1);
  }
  return m;
}

/** 两段话有多像：去空白和标点后，按相邻两字的重合比例算，中间插几个字也不会一下子判成两段 */
function replyOverlap(a: string, b: string): number {
  const x = normReply(a);
  const y = normReply(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const shorter = x.length <= y.length ? x : y;
  const longer = x.length <= y.length ? y : x;
  if (longer.includes(shorter)) return shorter.length / longer.length;
  if (x.length < 2 || y.length < 2) return 0;
  const A = bigrams(x);
  const B = bigrams(y);
  let inter = 0;
  for (const [g, n] of A) inter += Math.min(n, B.get(g) ?? 0);
  return (2 * inter) / (x.length - 1 + (y.length - 1));
}

/** 同一开头反复出现：整段被重说了几遍（措辞可以略有差别），只留最后一遍 */
function collapseRestatedBlocks(t: string): string | undefined {
  const headLen = Math.min(18, Math.floor(t.length / 4));
  if (headLen < 10) return;
  const head = t.slice(0, headLen);
  if (head.trim().length < 8) return;
  const hits: number[] = [];
  for (let i = 0; i <= t.length - headLen; ) {
    const at = t.indexOf(head, i);
    if (at < 0) break;
    hits.push(at);
    i = at + headLen;
  }
  if (hits.length < 2 || hits[0] !== 0) return;
  const blocks = hits.map((h, i) => t.slice(h, i + 1 < hits.length ? hits[i + 1] : t.length).trim());
  const last = blocks[blocks.length - 1]!;
  if (last.length < 40) return;
  if (blocks.every(b => replyOverlap(b, last) >= 0.68)) return last;
}

/** 相邻两句几乎是同一句的改写：留更完整的那句 */
function collapseNearSentences(t: string): string {
  const parts = t.split(/(?<=[。！？\n])/);
  if (parts.length < 2) return t;
  const out: string[] = [];
  for (const p of parts) {
    const prev = out[out.length - 1];
    if (prev && normReply(prev).length >= 24 && replyOverlap(prev, p) >= 0.78) {
      if (normReply(p).length >= normReply(prev).length) out[out.length - 1] = p;
      continue;
    }
    out.push(p);
  }
  return out.join("");
}

/** 终稿若是同一段话重复了好几遍，或同一意思换几个字又说一遍，只留一遍 */
export function collapseRepeatedReply(text: string): string {
  const raw = text ?? "";
  const t = raw.trim();
  if (t.length < 48) return raw;
  let cur = t;
  for (let k = 6; k >= 2; k--) {
    if (cur.length % k !== 0) continue;
    const unit = cur.slice(0, cur.length / k);
    if (unit.length >= 24 && unit.repeat(k) === cur) {
      cur = unit.trim();
      break;
    }
  }
  for (let i = 0; i < 4; i++) {
    const next = collapseRestatedBlocks(cur);
    if (!next || next === cur) break;
    cur = next;
  }
  const collapsed = collapseNearSentences(cur).trim();
  if (collapsed !== t) {
    const lead = raw.match(/^\s*/)?.[0] ?? "";
    const tail = raw.match(/\s*$/)?.[0] ?? "";
    return lead + collapsed + tail;
  }
  return raw;
}

/** 已经写出一段能看的结论：收尾状态即使报错，也不该把整轮打成失败 */
export function looksLikeFinishedReply(text: string): boolean {
  const t = (text ?? "").trim();
  if (t.length < 60) return false;
  return /[。！？.!?」』）)]$/.test(t) || t.includes("\n");
}
