import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { candidateIdeBins, findIde, findIdeById, ideArgs, openInIde, whichOnPath } from "../src/tools/ide";

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true });
});

describe("用 IDE 打开任务工作区 / 文件", () => {
  it("whichOnPath：PATH 里有就返回，没有就 undefined", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ide-"));
    roots.push(dir);
    const bin = path.join(dir, process.platform === "win32" ? "idea64.exe" : "idea");
    fs.writeFileSync(bin, "");
    expect(whichOnPath(path.basename(bin), dir)).toBe(bin);
    expect(whichOnPath("no-such-ide-zzz", dir)).toBeUndefined();
  });

  it("candidateIdeBins / findIdeById：按 IDE 扫安装目录（强制按 win32 规则，Linux CI 也能跑）", () => {
    const pf = fs.mkdtempSync(path.join(os.tmpdir(), "pf-"));
    roots.push(pf);
    const ideaBin = path.join(pf, "IntelliJ IDEA 2026.1", "bin");
    fs.mkdirSync(ideaBin, { recursive: true });
    const exe = path.join(ideaBin, "idea64.exe");
    fs.writeFileSync(exe, "");
    expect(candidateIdeBins(os.homedir(), pf, "", "idea", "win32").some(p => p.includes("idea64.exe"))).toBe(true);
    // findIdeById 在非 Windows 上主要靠 PATH；这里把假 bin 放进 PATH 验证
    const pathDir = fs.mkdtempSync(path.join(os.tmpdir(), "idepath-"));
    roots.push(pathDir);
    const pathBin = path.join(pathDir, process.platform === "win32" ? "idea64.exe" : "idea");
    fs.writeFileSync(pathBin, "");
    expect(findIdeById("idea", { pathEnv: pathDir, programFiles: pf, localAppData: "" })).toBe(pathBin);
    expect(findIde({ pathEnv: pathDir, programFiles: "", localAppData: "" })).toBe(pathBin);
  });

  it("ideArgs：JetBrains 用 --line；VS Code 系用 -g path:line", () => {
    expect(ideArgs("idea", "C:\\a\\b.ts", 12)).toEqual(["--line", "12", "C:\\a\\b.ts"]);
    expect(ideArgs("idea", "C:\\a")).toEqual(["C:\\a"]);
    expect(ideArgs("cursor", "/x/y.ts", 3)).toEqual(["-g", "--", "/x/y.ts:3"]);
    expect(ideArgs("vscode", "/x")).toEqual(["-n", "--", "/x"]);
  });

  it("openInIde：目录 / 文件；指定 IDE；找不到时报错", () => {
    expect(openInIde(path.join(os.tmpdir(), "no-such-dir-zzz"), { find: () => "x" }).ok).toBe(false);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wt-"));
    roots.push(dir);
    const file = path.join(dir, "a.ts");
    fs.writeFileSync(file, "x");
    expect(openInIde(dir, { find: () => undefined }).error).toMatch(/没找到/);
    const launched: string[][] = [];
    const r = openInIde(file, { ide: "idea", find: () => "C:\\idea64.exe", line: 9, spawn: (b, a) => void launched.push([b, ...a]) });
    expect(r).toMatchObject({ ok: true, bin: "C:\\idea64.exe", ide: "idea" });
    expect(launched[0]).toEqual(["C:\\idea64.exe", "--line", "9", path.resolve(file)]);
  });
});
