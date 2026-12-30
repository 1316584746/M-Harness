import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { LarkCliChannel, type LarkCliCfg } from "../src/channels/lark-cli";
import { SessionManager } from "../src/channels/session";
import { parseConfig } from "../src/config";
import { Runtime } from "../src/runtime";
import { startEchoLlm } from "./helpers/echo-llm";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fake lark-"));
const eventsFile = path.join(dir, "events.ndjson");
const outFile = path.join(dir, "replies.ndjson");

// 假的 lark-cli：模拟 `event consume`（ready 标记 + NDJSON）、`api GET bot/v3/info`、`im +messages-reply`
const fake = path.join(dir, "fake-lark-cli.mjs");
fs.writeFileSync(
  fake,
  `import fs from "node:fs";
const a = process.argv.slice(2);
const events = process.env.FAKE_EVENTS, out = process.env.FAKE_OUT;
if (a[0] === "event") {
  console.error("[event] ready event_key=im.message.receive_v1");
  for (const l of fs.readFileSync(events, "utf8").split("\\n").filter(Boolean)) console.log(l);
  process.stdin.resume();               // 无界运行：stdin EOF = 优雅退出
  process.stdin.on("end", () => { console.error("[event] exited — reason: signal"); process.exit(0); });
} else if (a[0] === "api") {
  console.log(JSON.stringify({ ok: true, data: { open_id: "ou_bot" } }));
} else if (a[0] === "im") {
  let s = ""; process.stdin.on("data", d => s += d);
  process.stdin.on("end", () => {
    fs.appendFileSync(out, JSON.stringify({ args: a, body: s }) + "\\n");
    console.log(JSON.stringify({ ok: true }));
  });
}`,
);

const cfg = (over: Partial<LarkCliCfg> = {}): LarkCliCfg => ({
  bin: process.execPath,
  binArgs: [fake],
  groupRequireMention: true,
  replyFormat: "markdown",
  allowUsers: [],
  allowChats: [],
  ...over,
});

const ev = (over: any) => ({
  type: "im.message.receive_v1",
  chat_id: "oc_1",
  chat_type: "p2p",
  message_id: "om_" + Math.random().toString(36).slice(2),
  message_type: "text",
  sender_id: "ou_user",
  sender_type: "user",
  content: "你好",
  mentions: [],
  ...over,
});

const wait = async (cond: () => boolean, ms = 8000) => {
  for (let t = 0; t < ms && !cond(); t += 50) await new Promise(r => setTimeout(r, 50));
};
const replies = () => (fs.existsSync(outFile) ? fs.readFileSync(outFile, "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l)) : []);

describe("飞书 CLI 通道（lark-cli 长连接）", () => {
  it("单聊：消费事件 → 会话处理 → 通过 `im +messages-reply` 回复（正文走 stdin）", async () => {
    process.env.FAKE_EVENTS = eventsFile;
    process.env.FAKE_OUT = outFile;
    fs.writeFileSync(eventsFile, JSON.stringify(ev({ message_id: "om_single", content: "请回复 你好 *粗体*" })) + "\n");
    fs.rmSync(outFile, { force: true });

    const llm = await startEchoLlm();
    const rt = new Runtime(parseConfig({ traceDir: path.join(dir, "traces"), defaultProvider: "echo", providers: { echo: llm.provider } }));
    const sessions = new SessionManager(rt, () => {});
    const ch = new LarkCliChannel(cfg(), () => {});
    ch.start(m => void sessions.handle(m));
    try {
      await wait(() => replies().some(x => x.args.includes("reactions") && x.body.includes("DONE")));
      const all = replies();
      const react = all.filter(x => x.args.includes("reactions"));
      const r = all.find(x => x.args.includes("+messages-reply"))!;
      expect(r.args).toEqual(expect.arrayContaining(["im", "+messages-reply", "--message-id", "om_single", "--as", "bot", "--markdown", "-"]));
      expect(r.body).toBe("【echo】请回复 你好 *粗体*");
      // 收到先点「Get」，做完回复后再点「DONE」
      expect(react.map(x => JSON.parse(x.body).reaction_type.emoji_type)).toEqual(["Get", "DONE"]);
      expect(react[0].args).toEqual(expect.arrayContaining(["im", "reactions", "create", "--message-id", "om_single", "--as", "bot", "--data", "-"]));
      expect(all.indexOf(react[0])).toBeLessThan(all.indexOf(r));
      expect(all.indexOf(react[1])).toBeGreaterThan(all.indexOf(r));
    } finally {
      ch.stop();
      await llm.close();
    }
  });

  it("过滤：机器人消息、重复消息、群里没 @ 机器人、@ 了别人、白名单之外", async () => {
    const got: string[] = [];
    const ch = new LarkCliChannel(cfg({ allowUsers: ["ou_user"] }), () => {});
    const push = (e: any) => ch.handleEvent(e, m => got.push(m.text));

    await push(ev({ sender_type: "bot", content: "我是机器人" }));
    const dup = ev({ message_id: "om_dup", content: "重复" });
    await push(dup);
    await push(dup);
    await push(ev({ chat_type: "group", content: "闲聊" }));
    await push(ev({ chat_type: "group", content: "@张三 看下", mentions: [{ id: "ou_zhang", key: "@_user_1", name: "张三" }] }));
    await push(ev({ sender_id: "ou_stranger", content: "陌生人" }));
    await push(
      ev({
        chat_type: "group",
        content: "@小助手 帮我查一下 @张三",
        mentions: [
          { id: "ou_bot", key: "@_user_1", name: "小助手" },
          { id: "ou_zhang", key: "@_user_2", name: "张三" },
        ],
      }),
    );
    expect(got).toEqual(["重复", "帮我查一下 @张三"]);
  });

  describe("正文 @名字 转真 @ 与等结果登记", () => {
    const capExec = (sent: Array<{ args: string[]; stdin?: string }>) => async (args: string[], stdin?: string) => {
      if (args.includes("api")) return { code: 0, stdout: JSON.stringify({ data: { open_id: "ou_bot" } }), stderr: "" };
      sent.push({ args, stdin });
      return { code: 0, stdout: JSON.stringify({ ok: true, data: { message_id: "om_sent" } }), stderr: "" };
    };
    const ownerEv = () =>
      ev({
        chat_type: "group",
        sender_id: "ou_kevin",
        sender_type: "user",
        sender_name: "梅国标（Kevin）",
        content: "@小助手 @娄丽丝梦游仙境 按王建清单处理",
        mentions: [
          { id: "ou_bot", key: "@_user_1", name: "小助手" },
          { id: "cli_lily", key: "@_user_2", name: "娄丽丝梦游仙境" },
        ],
      });
    const botEv = () =>
      ev({
        chat_type: "group",
        sender_id: "cli_lily",
        sender_type: "app",
        content: "@小助手 处理完了",
        mentions: [{ id: "ou_bot", key: "@_user_1", name: "小助手" }],
      });

    it("回复正文里手打的「@机器人」不发 cli_ 标签（文本里会被原样显示）：降级纯文字，但仍登记为等待目标", async () => {
      const sent: Array<{ args: string[]; stdin?: string }> = [];
      const ch = new LarkCliChannel(cfg({ allowUsers: ["ou_kevin"] }), () => {}, capExec(sent));
      const got: any[] = [];
      await ch.handleEvent(ownerEv(), m => got.push(m));
      expect(got).toHaveLength(1);
      await got[0].reply("同时将结果告知@娄丽丝梦游仙境，按清单处理");
      const r = sent.filter(x => x.args.includes("+messages-reply")).at(-1)!;
      expect(r.stdin).toContain("告知@娄丽丝梦游仙境，按清单处理");
      expect(r.stdin).not.toContain('<at user_id="cli_lily">');
    });

    it("登记等结果：对方机器人 @ 回来时命中，回复自动 @ 最初提问人，且只消费一次", async () => {
      const sent: Array<{ args: string[]; stdin?: string }> = [];
      const ch = new LarkCliChannel(cfg({ allowUsers: ["ou_kevin"] }), () => {}, capExec(sent));
      const got: any[] = [];
      const push = async (e: any) => {
        got.length = 0;
        await ch.handleEvent(e, m => got.push(m));
        return got[0];
      };
      const m1 = await push(ownerEv());
      await m1.reply("请 @娄丽丝梦游仙境 按王建清单处理");
      const m2 = await push(botEv());
      expect(m2?.expect?.fromId).toBe("ou_kevin");
      expect(m2?.expect?.targetName).toBe("娄丽丝梦游仙境");
      expect(m2?.context).toContain("等的回复到了");
      await m2.reply("处理完了，13 条结论如下");
      const last = sent.filter(x => x.args.includes("+messages-reply")).at(-1)!;
      expect(last.stdin!.startsWith('<at user_id="ou_kevin">')).toBe(true);
      const m3 = await push(botEv());
      expect(m3?.expect).toBeUndefined();
    });

    it("别的机器人 @ 进来：回复开头只 @ 真人归属者（机器人 cli_ 的 user_id 标签在文本里原样显示，跳过）", async () => {
      const sent: Array<{ args: string[]; stdin?: string }> = [];
      const ch = new LarkCliChannel(cfg({ allowUsers: ["ou_kevin"] }), () => {}, capExec(sent));
      const got: any[] = [];
      await ch.handleEvent(
        ev({
          chat_type: "group",
          sender_id: "cli_lily",
          sender_type: "app",
          content: "@小助手 @梅国标（Kevin）前端方案有 5 个契约想确认",
          mentions: [
            { id: "ou_bot", key: "@_user_1", name: "小助手" },
            { id: "ou_kevin", key: "@_user_2", name: "梅国标（Kevin）" },
          ],
        }),
        m => got.push(m),
      );
      expect(got).toHaveLength(1);
      await got[0].reply("5 个契约逐条答复如下");
      const r = sent.filter(x => x.args.includes("+messages-reply")).at(-1)!;
      expect(r.stdin!.startsWith('<at user_id="ou_kevin"></at> ')).toBe(true);
      expect(r.stdin).not.toContain('<at user_id="cli_lily">');
    });

    it("卡片收尾：正文开头依次 @ 多个 id（机器人 + 其他人），进行中不 @", async () => {
      const { progressCard } = await import("../src/channels/cards");
      const done = progressCard("答完了", true, false, { ats: ["cli_lily", "ou_kevin"] });
      expect(done).toContain("<at id=cli_lily></at> <at id=ou_kevin></at> 答完了");
      const doing = progressCard("处理中", false, false, { ats: ["cli_lily"] });
      expect(doing).not.toContain("<at id=cli_lily>");
    });

    it("会话层：expect 命中按主人权限续处理，不走访客只读通道", async () => {
      const llm = await startEchoLlm();
      try {
        const rt = new Runtime(parseConfig({ traceDir: path.join(dir, "traces-expect"), defaultProvider: "echo", providers: { echo: llm.provider } }));
        const sessions = new SessionManager(rt, () => {});
        let replied = "";
        await sessions.handle({
          channel: "feishu-cli",
          conversationId: "feishu:oc_exp",
          userId: "cli_lily",
          text: "处理完了，结论是字段对齐了",
          guest: true,
          expect: { task: "@娄丽丝梦游仙境 按清单处理", targetName: "娄丽丝梦游仙境", fromId: "ou_kevin", fromName: "梅国标（Kevin）" },
          reply: async (t: string) => {
            replied += t;
          },
        } as any);
        await wait(() => replied.length > 0);
        expect(replied).toContain("你等的回复到了");
        expect(replied).toContain("结论是字段对齐了");
        expect(replied).not.toContain("模型」类的 provider");
      } finally {
        await llm.close();
      }
    });
  });

  describe("群里其他人 @ 机器人提问（访客）", () => {
    const botExec = async (args: string[]) => ({ code: 0, stdout: args.includes("api") ? JSON.stringify({ data: { open_id: "ou_bot" } }) : "", stderr: "" });
    const atBot = (over: any = {}) =>
      ev({ chat_type: "group", sender_id: "ou_guest", content: "@小助手 这个接口怎么调", mentions: [{ id: "ou_bot", key: "@_user_1", name: "小助手" }], ...over });
    const run = async (c: LarkCliCfg, events: any[]) => {
      const got: Array<{ text: string; guest?: boolean }> = [];
      const ch = new LarkCliChannel(c, () => {}, botExec);
      for (const e of events) await ch.handleEvent(e, m => got.push({ text: m.text, guest: m.guest }));
      return got;
    };

    it("不在「允许的用户」里的群成员 @ 机器人：能提问，标记为访客", async () => {
      expect(await run(cfg({ allowUsers: ["ou_owner"] }), [atBot()])).toEqual([{ text: "这个接口怎么调", guest: true }]);
    });
    it("主人自己不会被标成访客", async () => {
      expect(await run(cfg({ allowUsers: ["ou_owner"] }), [atBot({ sender_id: "ou_owner" })])).toEqual([{ text: "这个接口怎么调", guest: undefined }]);
    });
    it("访客没 @ 机器人 / 只 @ 了别人 → 不响应（即使关了「群聊需要 @」）", async () => {
      const c = cfg({ allowUsers: ["ou_owner"], groupRequireMention: false });
      const other = atBot({ content: "@张三 看下", mentions: [{ id: "ou_zhang", key: "@_user_1", name: "张三" }] });
      expect(await run(c, [atBot({ content: "闲聊", mentions: [] }), other])).toEqual([]);
    });
    it("单聊里的陌生人一律忽略", async () => {
      expect(await run(cfg({ allowUsers: ["ou_owner"] }), [atBot({ chat_type: "p2p" })])).toEqual([]);
    });
    it("groupOpen=false：只有允许的用户能在群里用", async () => {
      expect(await run(cfg({ allowUsers: ["ou_owner"], groupOpen: false }), [atBot()])).toEqual([]);
    });
    it("设了 allowChats：只响应这些群", async () => {
      const c = cfg({ allowUsers: ["ou_owner"], allowChats: ["oc_ok"] });
      expect(await run(c, [atBot({ chat_id: "oc_other" }), atBot({ chat_id: "oc_ok" })])).toHaveLength(1);
    });
    it("访客限流：每人每分钟超过上限就提示、不派发", async () => {
      const sent: string[][] = [];
      const ch = new LarkCliChannel(cfg({ allowUsers: ["ou_owner"], guestRatePerMin: 2 }), () => {}, async (args, stdin) => {
        sent.push([...args, stdin ?? ""]);
        return botExec(args);
      });
      const got: string[] = [];
      for (let i = 0; i < 3; i++) await ch.handleEvent(atBot(), m => got.push(m.text));
      expect(got).toHaveLength(2);
      expect(sent.at(-1)!.at(-1)).toContain("太频繁");
    });
  });

  describe("别的机器人（智能体）在群里 @ 本机器人", () => {
    const botExec = async (args: string[]) => ({ code: 0, stdout: args.includes("api") ? JSON.stringify({ data: { open_id: "ou_bot" } }) : "", stderr: "" });
    // 江耳的Flowship 这样的智能体发出的：sender_type=app（也兼容 bot），带 @ 本机器人的 mention
    const botAt = (over: any = {}) =>
      ev({
        chat_type: "group",
        sender_id: "ou_other_bot",
        sender_type: "app",
        content: "@M-码上到 还有 4 个前端联调要用、麻烦确认的口径",
        mentions: [{ id: "ou_bot", key: "@_user_1", name: "M-码上到" }],
        ...over,
      });
    const run = async (c: LarkCliCfg, events: any[]) => {
      const got: Array<{ text: string; guest?: boolean }> = [];
      const ch = new LarkCliChannel(c, () => {}, botExec);
      for (const e of events) await ch.handleEvent(e, m => got.push({ text: m.text, guest: m.guest }));
      return got;
    };

    it("明确 @ 到本机器人 → 当成访客（只读）回应", async () => {
      const got = await run(cfg({ allowUsers: ["ou_owner"] }), [botAt()]);
      expect(got).toHaveLength(1);
      expect(got[0]).toMatchObject({ guest: true });
      expect(got[0]!.text).toContain("4 个前端联调要用");
    });
    it("没 @ 本机器人 / 单聊 / 自己 / botMentions=false → 一律不接", async () => {
      const c = cfg({ allowUsers: ["ou_owner"] });
      expect(await run(c, [botAt({ mentions: [] }), botAt({ chat_type: "p2p" }), botAt({ sender_id: "ou_bot" })])).toEqual([]);
      expect(await run(cfg({ allowUsers: ["ou_owner"], botMentions: false }), [botAt()])).toEqual([]);
    });
    it("回机器人时不 @ 回去（防两个机器人互 @ 转圈）", async () => {
      const sent: string[] = [];
      const ch = new LarkCliChannel(cfg({ allowUsers: ["ou_owner"] }), () => {}, async (args, stdin) => {
        if (args.includes("+messages-reply")) sent.push(stdin ?? "");
        return botExec(args);
      });
      await ch.handleEvent(botAt(), m => void m.reply("结论如下"));
      expect(sent.join("")).toContain("结论如下");
      expect(sent.join("")).not.toContain("<at user_id");
    });
    it("同一个机器人连着 @ 有上限（10 分钟 3 条）", async () => {
      const got: string[] = [];
      const ch = new LarkCliChannel(cfg({ allowUsers: ["ou_owner"] }), () => {}, botExec);
      for (let i = 0; i < 5; i++) await ch.handleEvent(botAt(), m => got.push(m.text));
      expect(got).toHaveLength(3);
    });
  });

  it("访客在群里提问：写类拒、查询放开（即使 toolPolicy 放开 / 自动批准）", () => {
    const rt = new Runtime(parseConfig({ channels: { toolPolicy: "inherit", autoApprove: true } as any }));
    const deny = (g: any) => (g as any).cfg?.policy ?? (g as any).policy;
    const guest = rt.guardFor("channel", true) as any;
    const gp = deny(guest);
    expect(gp?.write).toBe("deny");
    expect(gp?.network).toBe("allow");
    expect(deny(rt.guardFor("channel", false))?.write).not.toBe("deny");
    const tool = (name: string, risk: string) => ({ name, risk }) as any;
    const allows = (t: any, args: any) => guest.check(t, args).action === "allow";
    // 查询类全部放行：只读、联网、插件/MCP 查询工具（含查库 SQL=SELECT、SSH 读日志）
    expect(allows(tool("read_file", "read"), {})).toBe(true);
    expect(allows(tool("mcp__dbx__dbx_execute_query", "write"), { sql: "SELECT id FROM t LIMIT 10" })).toBe(true);
    expect(allows(tool("plugin__dbx__ssh_exec", "exec"), { command: "tail -n 100 /var/log/app.log" })).toBe(true);
    expect(allows(tool("mcp__dbx__dbx_describe_table", "write"), { table: "orders" })).toBe(true);
    // 写类一律拒：内置命令工具永不放行；写 SQL、写命令、写名工具（改文档/建 MR/造数）全拒
    expect(allows(tool("run_command", "exec"), { command: "ls" })).toBe(false);
    expect(allows(tool("write_file", "write"), { path: "x" })).toBe(false);
    expect(allows(tool("git_mr", "write"), {})).toBe(false);
    expect(allows(tool("mcp__dbx__dbx_execute_query", "write"), { sql: "DELETE FROM t WHERE id=1" })).toBe(false);
    expect(allows(tool("mcp__dbx__dbx_execute_query", "write"), { sql: "UPDATE t SET a=1" })).toBe(false);
    expect(allows(tool("plugin__dbx__ssh_exec", "exec"), { command: "rm -rf /tmp/x" })).toBe(false);
    expect(allows(tool("plugin__dbx__ssh_exec", "exec"), { command: "tail -f app.log > /tmp/x.log" })).toBe(false);
    expect(allows(tool("mcp__feishu__update_doc", "write"), {})).toBe(false);
    expect(allows(tool("plugin__gitlab__create_merge_request", "write"), {})).toBe(false);
    expect(allows(tool("mcp__factory__factory_run", "write"), {})).toBe(false);
  });

  it("访客不能用外部 Agent（它不受只读护栏约束）：退到模型类 provider，没有就返回 undefined", () => {
    const agent = { type: "cli", preset: "codex" } as const;
    const model = { type: "openai-compat", baseURL: "http://127.0.0.1:1", apiKey: "k", model: "m" } as const;
    const both = new Runtime(parseConfig({ defaultProvider: "agent", providers: { agent, model } as any }));
    expect(both.guestProvider("agent")).toBe("model");
    expect(both.guestProvider("model")).toBe("model");
    const only = new Runtime(parseConfig({ defaultProvider: "agent", providers: { agent } as any }));
    expect(only.guestProvider("agent")).toBeUndefined();
  });

  it("非文本消息给出提示而不派发", async () => {
    const sent: string[][] = [];
    const ch = new LarkCliChannel(cfg(), () => {}, async (args, stdin) => {
      sent.push([...args, stdin ?? ""]);
      return { code: 0, stdout: JSON.stringify({ data: { open_id: "ou_bot" } }), stderr: "" };
    });
    const got: string[] = [];
    await ch.handleEvent(ev({ message_type: "audio", content: "[语音]" }), m => got.push(m.text));
    expect(got).toEqual([]);
    expect(sent.at(-1)!.at(-1)).toContain("暂时只支持文字");
  });

  it("回复失败（非 0 退出码）会抛出，由会话层兜底记录", async () => {
    const ch = new LarkCliChannel(cfg(), () => {}, async () => ({ code: 1, stdout: "", stderr: "permission denied" }));
    await expect(ch.reply("om_x", "hi")).rejects.toThrow("permission denied");
  });

  it("长回复自动分段", async () => {
    const calls: string[] = [];
    const ch = new LarkCliChannel(cfg(), () => {}, async (_a, stdin) => {
      calls.push(stdin ?? "");
      return { code: 0, stdout: "{}", stderr: "" };
    });
    await ch.reply("om_x", ("很长的一行内容\n").repeat(1000));
    expect(calls.length).toBeGreaterThan(1);
    expect(calls.every(c => c.length <= 3500)).toBe(true);
  });
});

describe("机器人 open_id 取不到时不会永久变哑", () => {
  const botInfo = { code: 0, stdout: JSON.stringify({ ok: true, data: { open_id: "ou_bot" } }), stderr: "" };
  it("首次失败不永久缓存：60 秒内不反复调，过期后重试成功，群里 @ 机器人能识别", async () => {
    let apiCalls = 0;
    const got: string[] = [];
    const now0 = Date.now();
    let now = now0;
    const spy = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      const ch = new LarkCliChannel(cfg({ allowUsers: ["ou_owner"] }), () => {}, async args => {
        if (args.includes("/open-apis/bot/v3/info")) {
          apiCalls++;
          return apiCalls === 1 ? { code: 1, stdout: "", stderr: "lark-cli boom" } : botInfo;
        }
        return { code: 0, stdout: "{}", stderr: "" };
      });
      const push = (e: any) => ch.handleEvent(e, m => got.push(m.text));
      await push(ev({ sender_id: "ou_owner", content: "在吗" }));
      expect(apiCalls).toBe(1);
      await push(ev({ sender_id: "ou_owner", content: "还在吗" }));
      expect(apiCalls).toBe(1); // 冷却期内不再调
      // 还没拿到 bot id 时，群里访客 @ 人不响应（不会把别人的 @ 当成叫它）
      await push(ev({ chat_type: "group", sender_id: "ou_guest", content: "@机器人 你好", mentions: [{ id: "ou_bot", key: "@_user_1", name: "机器人" }] }));
      expect(got).toEqual(["在吗", "还在吗"]);
      // 冷却过后重试成功，群里的 @ 能认出来了
      now = now0 + 61_000;
      await push(ev({ chat_type: "group", sender_id: "ou_guest", content: "@机器人 你好", mentions: [{ id: "ou_bot", key: "@_user_1", name: "机器人" }] }));
      expect(apiCalls).toBe(2);
      expect(got.at(-1)).toBe("你好");
    } finally {
      spy.mockRestore();
    }
  });

  it("同时到的多条消息共享一次取 open_id，不会各自起一个 lark-cli", async () => {
    let apiCalls = 0;
    let inflight = 0;
    let maxInflight = 0;
    const got: string[] = [];
    const ch = new LarkCliChannel(cfg(), () => {}, async args => {
      if (args.includes("/open-apis/bot/v3/info")) {
        apiCalls++;
        inflight++;
        maxInflight = Math.max(maxInflight, inflight);
        await new Promise(r => setTimeout(r, 30));
        inflight--;
        return botInfo;
      }
      return { code: 0, stdout: "{}", stderr: "" };
    });
    await Promise.all([
      ch.handleEvent(ev({ message_id: "om_a", content: "第一条" }), m => got.push(m.text)),
      ch.handleEvent(ev({ message_id: "om_b", content: "第二条" }), m => got.push(m.text)),
    ]);
    expect(apiCalls).toBe(1);
    expect(maxInflight).toBe(1);
    expect(got.sort()).toEqual(["第一条", "第二条"]);
  });
});
