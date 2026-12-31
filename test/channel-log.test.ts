import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ChannelLog } from "../desktop/main/channel-log";

// ChannelLog 从 backend.ts 拆出（M6 通道分区第一块）：内存环/落盘/轮转口径不变，用真实临时目录锁定
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mh-chlog-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("ChannelLog（拆自 backend 的通道日志）", () => {
  it("记一行：进内存环、落盘、推给界面三者齐全", () => {
    const sent: string[] = [];
    const log = new ChannelLog({ home: () => dir, send: s => sent.push(s) });
    log.log("第一行");
    log.log("第二行");
    expect(log.recent()).toHaveLength(2);
    expect(log.recent()[0]).toContain("第一行");
    expect(sent).toHaveLength(2);
    expect(sent[1]).toContain("第二行");
    const file = fs.readFileSync(path.join(dir, "channel-logs.log"), "utf8");
    expect(file).toContain("第一行");
    expect(file).toContain("第二行");
  });

  it("内存环超 500 一次性切掉最老 100 行，recent 默认取最后 200", () => {
    const log = new ChannelLog({ home: () => dir, send: () => {} });
    for (let i = 0; i < 510; i++) log.log(`行${i}`);
    expect(log.recent(1000)).toHaveLength(410);
    expect(log.recent(1000)[0]).toContain("行100");
    expect(log.recent()).toHaveLength(200);
    expect(log.recent()[0]).toContain("行310");
  });

  it("落盘文件超 1MB 时改名留旧版一份，新文件只含新行", () => {
    const home2 = fs.mkdtempSync(path.join(os.tmpdir(), "mh-chlog2-"));
    try {
      fs.writeFileSync(path.join(home2, "channel-logs.log"), "x".repeat(1_000_001));
      const log = new ChannelLog({ home: () => home2, send: () => {} });
      log.log("轮转后的行");
      const rotated = fs.readFileSync(path.join(home2, "channel-logs.1.log"), "utf8");
      expect(rotated.length).toBe(1_000_001);
      const fresh = fs.readFileSync(path.join(home2, "channel-logs.log"), "utf8");
      expect(fresh).toContain("轮转后的行");
      expect(fresh).not.toContain("xxx");
    } finally {
      fs.rmSync(home2, { recursive: true, force: true });
    }
  });

  it("落盘失败（home 是个文件）不抛、不丢内存环与推送", () => {
    const fileHome = path.join(dir, "not-a-dir");
    fs.writeFileSync(fileHome, "x");
    const sent: string[] = [];
    const log = new ChannelLog({ home: () => fileHome, send: s => sent.push(s) });
    expect(() => log.log("写不进也不要炸")).not.toThrow();
    expect(log.recent()).toHaveLength(1);
    expect(sent).toHaveLength(1);
  });
});
