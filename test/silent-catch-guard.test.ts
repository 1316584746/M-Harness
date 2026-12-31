import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * 静默吞错守卫（不变式 7/12 的收口）：`.catch(() => {})` 与空块 catch 是合法的 best-effort，
 * 但每一处都必须在同一行带上「为何可吞」的理由注释——没注释的吞错等于静默，出问题时无从复查。
 * 新增吞错点请先想清属于哪一类（清理不盖原始错误 / 通知不打断主流程 / 队列链保活 / 后台预取），
 * 把理由写在 catch 同一行；关键路径不要吞，改成留痕（console.error 在桌面版会落 main-errors.log）。
 */
const ROOTS = ["src", "desktop/main", "desktop/preload", "desktop/shared", "desktop/renderer/src"];

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...sourceFiles(p));
    else if (/\.(ts|tsx)$/.test(e.name)) out.push(p);
  }
  return out;
}

describe("静默吞错守卫：每处空 catch 必须带理由注释", () => {
  it("无注释的 .catch(() => {}) / 空块 catch 为零", () => {
    const offenders: string[] = [];
    const patterns = [/\.catch\(\(\) => \{\}\)/g, /catch\s*\([^)]*\)\s*\{\s*\}/g];
    for (const root of ROOTS) {
      for (const file of sourceFiles(path.join(process.cwd(), root))) {
        const text = fs.readFileSync(file, "utf8");
        for (const re of patterns) {
          for (const m of text.matchAll(re)) {
            const start = m.index;
            const eol = text.indexOf("\n", start);
            const restOfLine = text.slice(start, eol < 0 ? text.length : eol);
            if (!restOfLine.includes("//")) {
              const lineNo = text.slice(0, start).split("\n").length;
              offenders.push(`${path.relative(process.cwd(), file)}:${lineNo} ${restOfLine.trim().slice(0, 80)}`);
            }
          }
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
