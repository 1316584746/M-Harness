import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { writeFileAtomic } from "../desktop/main/atomic";

describe("writeFileAtomic", () => {
  it("覆盖写入、不留临时文件", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "atomic-"));
    try {
      const f = path.join(dir, "a.json");
      writeFileAtomic(f, "one");
      writeFileAtomic(f, "two", { encoding: "utf8" });
      expect(fs.readFileSync(f, "utf8")).toBe("two");
      expect(fs.readdirSync(dir)).toEqual(["a.json"]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("目标被当成目录之类改名不了时：退回直接写并报原错，不留临时文件", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "atomic-"));
    try {
      const f = path.join(dir, "d");
      fs.mkdirSync(f);
      expect(() => writeFileAtomic(f, "x")).toThrow();
      expect(fs.readdirSync(dir)).toEqual(["d"]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
