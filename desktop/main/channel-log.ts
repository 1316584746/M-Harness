import * as fs from "node:fs";
import * as path from "node:path";

/**
 * 通道日志——从 backend.ts 渐进拆出的第六块（M6 通道分区第一块）。
 * 内存环给界面看，同时落盘到数据 home 的 channel-logs.log（错误必落盘，打包版看不见 console）；
 * 只依赖数据 home 和向界面推送的回调，不碰通道本身的状态。文件超 1MB 时改名留一份旧的再新写，防无限增长。
 */
export interface ChannelLogDeps {
  /** 数据 home（日志文件落它下面） */
  home: () => string;
  /** 把一行日志推给界面（channel:log） */
  send: (line: string) => void;
}

/** 内存环上限：超过就一次性切掉最老的一批，避免每行都 splice */
const RING_MAX = 500;
const RING_TRIM = 100;
/** 落盘文件大小上限，超过轮转 */
const FILE_MAX_BYTES = 1_000_000;

export class ChannelLog {
  private lines: string[] = [];

  constructor(private deps: ChannelLogDeps) {}

  /** 最近的 N 行（界面初始展示用，默认 200） */
  recent(n = 200): string[] {
    return this.lines.slice(-n);
  }

  /**
   * 记一行通道日志：进内存环、落盘（失败吞掉，留痕不能打断通道主流程）、推给界面。
   * 落盘文件超 1MB 时先改名留一份旧的（channel-logs.1.log）再新写。
   */
  log(line: string): void {
    const s = `${new Date().toLocaleTimeString()} ${line}`;
    this.lines.push(s);
    if (this.lines.length > RING_MAX) this.lines.splice(0, RING_TRIM);
    try {
      const file = path.join(this.deps.home(), "channel-logs.log");
      try {
        if (fs.statSync(file).size > FILE_MAX_BYTES) fs.renameSync(file, path.join(this.deps.home(), "channel-logs.1.log"));
      } catch { /* 文件还不存在时 stat 会抛，正常 */ }
      fs.appendFileSync(file, `${s}\n`, "utf8");
    } catch { /* 落盘只是留痕，失败不能打断通道 */ }
    this.deps.send(s);
  }
}
