import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { checkCliCommand, commandExists, decodeCliOutput, decodeCliText, resolveCommand } from "../src/models/cli-check";

describe("decodeCliOutput：CLI 检测输出解码", () => {
  it("UTF-8 输出原样取第一行", () => {
    expect(decodeCliOutput(Buffer.from("agy 版本 1.2.3（abc）\n第二行", "utf8"))).toBe("agy 版本 1.2.3（abc）");
  });

  it("Windows 控制台 GBK 输出能解出中文，不留乱码", () => {
    // 「版本」的 GBK 字节：版 B0E6、本 B1BE
    const buf = Buffer.concat([Buffer.from("agy ", "ascii"), Buffer.from([0xb0, 0xe6, 0xb1, 0xbe]), Buffer.from(" 1.0", "ascii")]);
    expect(decodeCliOutput(buf)).toBe("agy 版本 1.0");
  });

  it("剥掉 ANSI 颜色码，跳过空行取第一个有内容行", () => {
    expect(decodeCliOutput(Buffer.from("\n\u001b[32magy 1.0\u001b[0m\n", "utf8"))).toBe("agy 1.0");
  });

  it("两种编码都解不干净时返回空串（调用方改用通用文案，不把乱码拼进界面）", () => {
    expect(decodeCliOutput(Buffer.alloc(24, 0xff))).toBe("");
  });

  it("不存在的命令判为不可用（Windows cmd 垫片的报错不能当成版本输出）", async () => {
    const r = await checkCliCommand("mh-definitely-not-a-real-command-xyz");
    expect(r.ok).toBe(false);
    expect(r.error ?? "").toMatch(/找不到命令/);
  });

  it("decodeCliText：GBK 多行输出整段解出（不是只取首行）", () => {
    // GBK 字节：第一行 = B5DA D2BB D0D0；命令不存在 = C3FC C1EE B2BB B4E6 D4DA
    const buf = Buffer.concat([
      Buffer.from([0xb5, 0xda, 0xd2, 0xbb, 0xd0, 0xd0]),
      Buffer.from("\n", "ascii"),
      Buffer.from([0xc3, 0xfc, 0xc1, 0xee, 0xb2, 0xbb, 0xb4, 0xe6, 0xd4, 0xda]),
      Buffer.from("\n", "ascii"),
    ]);
    expect(decodeCliText(buf)).toBe("第一行\n命令不存在\n");
  });

  it("decodeCliText：UTF-8 输出剥 ANSI、保留换行；纯垃圾字节返回空串", () => {
    expect(decodeCliText(Buffer.from("\u001b[31m你好\u001b[0m\n第二行", "utf8"))).toBe("你好\n第二行");
    expect(decodeCliText(Buffer.alloc(24, 0xff))).toBe("");
  });

  it("commandExists：PATH 里真命令与绝对路径找得到，假名与空串找不到", () => {
    expect(commandExists(path.basename(process.execPath))).toBe(true);
    expect(commandExists(process.execPath)).toBe(true);
    expect(commandExists("mh-definitely-not-a-real-command-xyz")).toBe(false);
    expect(commandExists("")).toBe(false);
    expect(commandExists("  ")).toBe(false);
  });
});

describe("resolveCommand：装好不在 PATH 也能找到（官方安装脚本不改 PATH 的兜底）", () => {
  it("PATH 里没有、但在常见安装目录（agy 官方目录 / ~/.local/bin）的命令算存在并解析为绝对路径", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "mh-knownbin-"));
    const isWin = process.platform === "win32";
    const exeName = isWin ? "agy.exe" : "agy";
    const agyFile = path.join(root, "agy", "bin", exeName);
    const localFile = path.join(root, ".local", "bin", exeName);
    fs.mkdirSync(path.dirname(agyFile), { recursive: true });
    fs.mkdirSync(path.dirname(localFile), { recursive: true });
    fs.writeFileSync(agyFile, "");
    fs.writeFileSync(localFile, "");
    const saved: Record<string, string | undefined> = {
      PATH: process.env.PATH,
      LOCALAPPDATA: process.env.LOCALAPPDATA,
      APPDATA: process.env.APPDATA,
      HOME: process.env.HOME,
      USERPROFILE: process.env.USERPROFILE,
    };
    process.env.PATH = "";
    process.env.LOCALAPPDATA = root;
    process.env.APPDATA = path.join(root, "appdata");
    process.env.HOME = root;
    process.env.USERPROFILE = root;
    try {
      expect(commandExists("agy")).toBe(true);
      expect(resolveCommand("agy")).toBe(isWin ? agyFile : localFile);
      expect(resolveCommand("mh-definitely-not-a-real-command-xyz")).toBe("mh-definitely-not-a-real-command-xyz");
      expect(resolveCommand(agyFile)).toBe(agyFile);
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
