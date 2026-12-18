import { describe, expect, it } from "vitest";
import { checkCliCommand, decodeCliOutput } from "../src/models/cli-check";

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
});
