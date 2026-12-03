import fs from "node:fs";

/**
 * 先写临时文件再改名：写到一半断电 / 进程被杀，原文件不会变成半截（配置、连接、授权这类丢不起的文件用）。
 * 改名失败（Windows 上目标被别的程序占着）就退回直接覆盖写，不能因为这个挡住保存。
 */
export function writeFileAtomic(file: string, data: string | Buffer, opts?: { mode?: number; encoding?: BufferEncoding }): void {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, data, { ...(opts?.mode !== undefined ? { mode: opts.mode } : {}), ...(opts?.encoding ? { encoding: opts.encoding } : {}) });
    fs.renameSync(tmp, file);
  } catch {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* 临时文件清不掉也无所谓 */
    }
    fs.writeFileSync(file, data, { ...(opts?.mode !== undefined ? { mode: opts.mode } : {}), ...(opts?.encoding ? { encoding: opts.encoding } : {}) });
  }
}
