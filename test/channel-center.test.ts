import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ChannelCenter } from "../desktop/main/channel-center";
import { GroupRegistry } from "../desktop/main/group-registry";
import { ApprovalGate } from "../src/channels/group-task";

// ChannelCenter 从 backend.ts 拆出（M6 通道分区第四块）：这里只测不碰外部命令的短路路径
// （没配飞书时的启停/检查/上线提醒），真登录/真启动由打包冒烟覆盖
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mh-chcenter-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const make = (cfg: any = {}) =>
  new ChannelCenter({
    home: () => dir,
    config: () => ({ channels: {}, repos: {}, office: {}, ...cfg }) as never,
    configText: () => "{}",
    saveConfig: () => ({ ok: true }),
    runtime: () => { throw new Error("不应建 Runtime"); },
    log: () => {},
    ready: () => false,
    sendGroupLog: () => {},
    keepAwake: () => {},
    registry: new GroupRegistry(),
    gate: new ApprovalGate(),
    dispatch: async () => false,
    stopGroup: () => false,
    cliSpec: () => ({ bin: "lark-cli" }),
    loggingIn: () => new Set<string>(),
  });

describe("ChannelCenter（拆自 backend 的飞书通道本体）", () => {
  it("没配 larkCli 时 start 明确报错不抛，stop 无操作，running 为 false", async () => {
    const c = make();
    expect(c.running).toBe(false);
    expect(c.start()).toEqual({ ok: false, error: "配置里没有 channels.larkCli，请先在「设置」里添加" });
    expect(() => c.stop()).not.toThrow();
    expect(c.running).toBe(false);
  });

  it("机器人前置检查在未绑定时第一步就红并给出登录引导（不调外部命令）", async () => {
    const r = await make().feishuBotCheck();
    expect(r.ok).toBe(false);
    expect(r.message).toBe("还没有机器人");
    expect(r.steps[0]).toMatchObject({ name: "机器人已绑定", ok: false });
  });

  it("未绑定时打招呼拒绝、上线提醒静默无操作", async () => {
    const c = make();
    await expect(c.feishuBotHello()).resolves.toMatchObject({ ok: false });
    await expect(c.onlineNotice("0.0.0-test")).resolves.toBeUndefined();
  });
});
