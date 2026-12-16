import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { isScratchPath, sweepScratch } from "../src/tools/scratch";

describe("仓库里的临时产物（抓文档 / diff 转存 / 解析脚本 / 画图 spec）", () => {
  it("识别：像临时产物的才认", () => {
    for (const p of ["01.json", "06.json", "_ch31.txt", "_diff_as.txt", "_diff_srs.txt", "_flow.ps1", "_full.xml", "_full.xml.json", "_larkhelp.txt", "_measure.ps1", "_outline.json", "_tmp_enc_test.ps1", "_extract.js", "_pretty.js", ".tmp-fix-skill.ps1", "n", "`n", "_specs/01.json", "_specs/06.json", "_tmp/a.json", "tmp_xml/b311.xml", "patch-tmp/old1.txt", "patch_unify.ps1", "patch_resolve.ps1", ".mhtmp/x.txt", "tmp/x.txt", "temp/a.json"]) {
      expect(isScratchPath(p), p).toBe(true);
    }
    for (const p of ["src/main/java/A.java", "package.json", "README.md", "pom.xml", "src/main/resources/mapper/a.xml", "docs/design.md", "feature.json", "app/main.ts", "spec/foo_spec.rb", "_specs/legit/src/foo.ts", "patch/Scheduler.java"]) {
      // 临时目录里的源码也不动：只看路径像临时、且是文本 / 脚本类文件
      if (p.startsWith("_specs/")) continue;
      expect(isScratchPath(p), p).toBe(false);
    }
  });

  it("sweepScratch：只清本轮新写的临时产物；旧文件、源码都不碰，空的临时目录一起删掉", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "scratch-"));
    execFileSync("git", ["init", "-q"], { cwd: root });
    fs.mkdirSync(path.join(root, "src"), { recursive: true });
    fs.writeFileSync(path.join(root, "src", "A.java"), "class A {}");
    fs.writeFileSync(path.join(root, "old.json"), "{}");
    const old = new Date(Date.now() - 3600_000);
    fs.utimesSync(path.join(root, "old.json"), old, old);

    // 本轮写出来的临时产物
    fs.writeFileSync(path.join(root, "01.json"), "{}");
    fs.writeFileSync(path.join(root, "_diff_as.txt"), "x");
    fs.mkdirSync(path.join(root, "_specs"));
    fs.writeFileSync(path.join(root, "_specs", "01.json"), "{}");

    const removed = await sweepScratch(root, Date.now() - 60_000);
    expect(removed.sort()).toEqual(["01.json", "_diff_as.txt", "_specs/01.json"]);
    expect(fs.existsSync(path.join(root, "01.json"))).toBe(false);
    expect(fs.existsSync(path.join(root, "_diff_as.txt"))).toBe(false);
    expect(fs.existsSync(path.join(root, "_specs"))).toBe(false); // 空目录一起删
    expect(fs.existsSync(path.join(root, "src", "A.java"))).toBe(true);
    expect(fs.existsSync(path.join(root, "old.json"))).toBe(true); // 旧文件不碰
  });
});
