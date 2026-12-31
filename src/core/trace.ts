import fs from "node:fs";
import path from "node:path";
import type { Emit, HarnessEvent } from "./types";

export interface TraceLine {
  ts: number;
  runId: string;
  event: HarnessEvent;
}

/** 把事件追加写入 <dir>/<runId>.jsonl，返回 emit 函数与文件路径 */
export function createJsonlTrace(dir: string, runId: string): { emit: Emit; file: string } {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${runId}.jsonl`);
  let writeErrors = 0;
  const emit: Emit = event => {
    try {
      fs.appendFileSync(file, JSON.stringify({ ts: Date.now(), runId, event } satisfies TraceLine) + "\n");
    } catch (e) {
      // 记录写失败不能影响运行（fanout 也会兜住），但绝不能再静默：打包版控制台错误没人看得见，
      // 必须落盘到记录上层目录的 trace-write-errors.log，下次卡死复查时第一眼就能看到是不是它在吞记录
      if (++writeErrors <= 3) {
        const msg = e instanceof Error ? e.message : String(e);
        console.error(`[trace] 写入运行记录失败（${file}）：${msg}`);
        try {
          fs.appendFileSync(path.join(dir, "..", "trace-write-errors.log"), `${new Date().toISOString()} ${file} ${msg}\n`);
        } catch {
          /* 留痕本身失败就算了 */
        }
      }
    }
  };
  return { emit, file };
}

/** 合并多个订阅者 */
export function fanout(...sinks: Array<Emit | undefined>): Emit {
  const list = sinks.filter((s): s is Emit => !!s);
  return e => {
    for (const s of list) {
      try {
        s(e);
      } catch {
        /* 订阅者异常不能影响主流程 */
      }
    }
  };
}

export function readTrace(file: string): TraceLine[] {
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map(l => JSON.parse(l) as TraceLine);
}

/**
 * 列表用：只读 trace 文件的首行（run_start）与末行（done），不整份读进来。
 * 「历史运行」页以前把目录里几百个几 MB 的 trace 全读一遍（实测 500MB 同步 IO，还会卡住主进程），只要这两行就够了。
 */
export function readTraceEnds(file: string, maxBytes = 256 * 1024): { first?: TraceLine; last?: TraceLine } {
  const parse = (s: string): TraceLine | undefined => {
    try {
      return JSON.parse(s) as TraceLine;
    } catch {
      return undefined;
    }
  };
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, "r");
    const size = fs.fstatSync(fd).size;
    if (size === 0) return {};
    const readRange = (start: number, len: number) => {
      const buf = Buffer.alloc(len);
      fs.readSync(fd!, buf, 0, len, start);
      return buf.toString("utf8");
    };
    const readAll = () => fs.readFileSync(file, "utf8").split("\n").map(l => l.trim()).filter(Boolean);

    // 头部：取第一个非空行；行比 maxBytes 还长（极少数超长 input）就回退全文件读
    let first: TraceLine | undefined;
    const headLen = Math.min(size, maxBytes);
    const headText = readRange(0, headLen);
    if (headLen === size || headText.includes("\n")) first = parse(headText.split("\n").find(l => l.trim()) ?? "");
    if (!first) first = parse(readAll()[0] ?? "");

    // 尾部：取最后一个非空行（末尾可能有换行）；尾行比 maxBytes 还长（超长 done 文本）也回退全文件读
    let last: TraceLine | undefined;
    const tailLen = Math.min(size, maxBytes);
    const tailText = readRange(size - tailLen, tailLen);
    if (tailLen === size || tailText.includes("\n")) last = parse(tailText.split("\n").map(l => l.trim()).filter(Boolean).at(-1) ?? "");
    if (!last) last = parse(readAll().at(-1) ?? "");

    return { ...(first ? { first } : {}), ...(last ? { last } : {}) };
  } catch {
    return {};
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }
}

/**
 * 清理很旧的 trace：超过 keepDays 天、且不在最近 keepCount 个里的 .jsonl 删掉。
 * 只删 *.jsonl 普通文件；返回删了多少个。
 */
export function pruneTraces(dir: string, opts: { keepDays?: number; keepCount?: number; now?: number } = {}): number {
  const keepDays = opts.keepDays ?? 30;
  const keepCount = opts.keepCount ?? 200;
  const now = opts.now ?? Date.now();
  let files: Array<{ f: string; mtime: number }>;
  try {
    files = fs
      .readdirSync(dir)
      .filter(f => f.endsWith(".jsonl"))
      .map(f => {
        try {
          return { f, mtime: fs.statSync(path.join(dir, f)).mtimeMs };
        } catch {
          return undefined;
        }
      })
      .filter((x): x is { f: string; mtime: number } => !!x)
      .sort((a, b) => b.mtime - a.mtime);
  } catch {
    return 0;
  }
  let n = 0;
  for (const x of files.slice(keepCount)) {
    if (now - x.mtime <= keepDays * 86_400_000) continue;
    try {
      const p = path.join(dir, x.f);
      if (!fs.statSync(p).isFile()) continue;
      fs.rmSync(p, { force: true });
      n++;
    } catch {
      /* 删不掉就下次再试 */
    }
  }
  return n;
}

export function newRunId(): string {
  const d = new Date();
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${Math.random().toString(36).slice(2, 6)}`;
}

/** 单行摘要，用于控制台 / replay */
export function formatEvent(e: HarnessEvent): string {
  const cut = (s: string, n = 160) => (s.length > n ? s.slice(0, n) + "…" : s).replace(/\n/g, "⏎");
  switch (e.type) {
    case "run_start":
      return `▶ run ${e.runId} provider=${e.provider} input=${cut(e.input, 80)}`;
    case "model_call":
      return `· [${e.step}] 调用模型 (${e.messages.length} 条消息)`;
    case "model_reply":
      return `· [${e.step}] 模型回复 ${e.ms}ms ${e.tokens}tok ${e.reply.toolCalls?.length ? `→ ${e.reply.toolCalls.length} 个工具调用` : cut(e.reply.message.content, 80)}`;
    case "tool_call":
      return `🔧 [${e.step}] ${e.name} ${cut(JSON.stringify(e.args), 120)}`;
    case "tool_blocked":
      return `⛔ [${e.step}] ${e.name} 被拦截：${e.reason}`;
    case "approval":
      return `🙋 [${e.step}] ${e.name} 审批${e.approved ? "通过" : "被拒"}`;
    case "tool_result":
      return `   [${e.step}] ${e.name} ✓ ${e.ms}ms ${cut(e.output, 100)}`;
    case "agent_progress":
      return `  … ${cut(e.line, 140)}`;
    case "context_trim":
      return `✂ 上下文压缩 ${e.before}→${e.after} tok，丢弃 ${e.dropped} 条`;
    case "done":
      return `■ 结束：${e.reason}${e.error ? " " + e.error : ""}${e.text ? " — " + cut(e.text, 100) : ""}`;
  }
}
