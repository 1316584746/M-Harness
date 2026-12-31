import * as fs from "node:fs";
import * as path from "node:path";
import { pruneTraces, readTrace, readTraceEnds } from "../../src/core/trace";
import type { TraceInfo, TraceLineDTO } from "../shared/api";

/**
 * 运行记录（trace）的列表与读取——从 backend.ts 渐进拆出的第一块。
 * 只依赖 trace 目录：配置重载后 traceDir 可能变化，故用惰性 getter 传入，不碰 Backend 的其它状态；
 * 具体读写仍委托 core/trace，本类只管「列目录、取首尾、守路径」这层桌面侧口径。
 */
export class TraceStore {
  constructor(private traceDir: () => string) {}

  /** 最近的运行记录列表：顺手清掉超 30 天且不在最近 200 个里的旧 trace（不然越攒越多几百 MB），只读首尾两行拼摘要 */
  list(): TraceInfo[] {
    const dir = this.traceDir();
    if (!fs.existsSync(dir)) return [];
    pruneTraces(dir);
    const files = fs
      .readdirSync(dir)
      .filter(f => f.endsWith(".jsonl"))
      .map(f => {
        const file = path.join(dir, f);
        try {
          const st = fs.statSync(file);
          return { f, file, mtime: st.mtimeMs, size: st.size };
        } catch {
          return undefined;
        }
      })
      .filter((x): x is { f: string; file: string; mtime: number; size: number } => !!x)
      .sort((a, b) => b.mtime - a.mtime)
      .slice(0, 300);
    return files.map(({ f, file, mtime, size }) => {
      let input = "";
      let provider = "";
      let reason = "";
      // 只读首尾两行，不把每个几 MB 的 trace 整份读进来（否则打开「历史运行」会卡住主进程）
      const { first, last } = readTraceEnds(file);
      const e = first?.event;
      if (e?.type === "run_start") {
        input = e.input;
        provider = e.provider;
      }
      const l = last?.event;
      if (l?.type === "done") reason = l.reason;
      return { file, name: f.replace(/\.jsonl$/, ""), mtime, size, input, provider, reason };
    });
  }

  /** 读取一份 trace 的全部行：只允许读 trace 目录内的 jsonl，防止渲染进程被利用来读任意文件 */
  read(file: string): TraceLineDTO[] {
    const dir = this.traceDir();
    const abs = path.resolve(file);
    if (path.dirname(abs).toLowerCase() !== dir.toLowerCase() || !abs.endsWith(".jsonl")) {
      throw new Error("非法的 trace 路径");
    }
    return readTrace(abs).map(l => ({ ts: l.ts, event: l.event }));
  }
}
