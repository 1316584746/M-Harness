import fs from "node:fs";
import path from "node:path";

/**
 * 状态文件落盘的统一口径（不变式 8）：
 * - writeFileAtomicSync：同目录临时文件写完再改名，写一半断电/崩溃不会把原文件写坏；
 * - backupCorruptFile：读到损坏文件时先改名备份（.corrupt-<时间>）再以空状态启动，不静默吞掉现场。
 * 桌面端另有 writeFileAtomic（desktop/main），同口径两处实现，改口只改这两处。
 */
export function writeFileAtomicSync(file: string, data: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data, "utf8");
  fs.renameSync(tmp, file);
}

export function backupCorruptFile(file: string): string | undefined {
  try {
    const bak = `${file}.corrupt-${new Date().toISOString().replace(/[:.]/g, "-")}`;
    fs.renameSync(file, bak);
    return bak;
  } catch {
    return undefined;
  }
}
