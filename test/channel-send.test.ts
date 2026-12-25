import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { SessionManager } from "../src/channels/session";
import type { IncomingMessage } from "../src/channels/types";
import { parseConfig } from "../src/config";
import { Runtime } from "../src/runtime";
import { channelSendGuide } from "../src/prompt/group";
import { startEchoLlm } from "./helpers/echo-llm";

const bind = { groupId: "oc_req", taskId: "t1", title: "订单退款优化", briefing: "【任务】订单退款优化\n关联仓库：\n- ms-order：D:/repo/ms-order", repos: ["ms-order"] };

describe("channelSendGuide：群里让它给别人 / 别的机器人发消息的做法", () => {
  it("带当前群 ID、发消息命令、@ 写法（写临时文件）、找 open_id 的办法、本任务通知可直接发到本群不要文案", () => {
    const g = channelSendGuide("oc_group1");
    for (const k of [
      "当前群 ID：oc_group1",
      "im +messages-send --chat-id oc_group1 --as bot --text @<临时文件>",
      "im +chat-messages-list",
      "contact +search-user",
      "<at user_id=",
      "--user-id ou_xxx",
      "不要把带 @ 的内容直接写在命令行",
      "可以直接发，不用先把文案交给用户复制",
    ])
      expect(g).toContain(k);
  });
  it("没有群 ID（单聊）：说直接回复，也照样给发消息命令", () => {
    const g = channelSendGuide(undefined);
    expect(g).toContain("单聊");
    expect(g).toContain("im +messages-send");
  });
});

describe("群里的权限：主人在没绑需求的群里也能动手（发消息 / 跑命令），但每次要确认；访客仍只读", () => {
  async function run(msg: Partial<IncomingMessage>) {
    const llm = await startEchoLlm();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mh-send-"));
    const rt = new Runtime(parseConfig({ traceDir: path.join(dir, "t"), defaultProvider: "echo", providers: { echo: llm.provider } }));
    const seen: Array<{ mode?: string; system?: string; guest?: boolean; hasApprove: boolean }> = [];
    const orig = rt.runTask.bind(rt);
    rt.runTask = (req: any) => (seen.push({ mode: req.mode, system: req.system, guest: req.guest, hasApprove: typeof req.approve === "function" }), orig(req));
    const out: string[] = [];
    const sm = new SessionManager(rt, () => {}, { binding: id => (id === "oc_req" ? bind : undefined), repoPath: () => dir });
    try {
      await sm.handle({
        channel: "feishu-cli",
        conversationId: "feishu:oc_free",
        userId: "ou_owner",
        text: "你帮我 @另一个机器人 问下现在几点",
        chatId: "oc_free",
        isGroup: true,
        reply: async t => void out.push(t),
        ...msg,
      } as IncomingMessage);
      return { seen, out };
    } finally {
      await llm.close();
    }
  }

  it("主人在这条没绑需求的群里：mode=local（能跑命令，每次由群里确认），系统提示带发消息做法（含本群 ID）", async () => {
    const { seen, out } = await run({});
    expect(seen).toHaveLength(1);
    expect(seen[0].mode).toBe("local");
    expect(seen[0].hasApprove).toBe(true);
    expect(seen[0].system).toContain("当前群 ID：oc_free");
    expect(seen[0].system).toContain("im +messages-send --chat-id oc_free --as bot");
    expect(out[0]).toContain("【echo】");
  });

  it("访客在这条群里：仍是只读（channel），不给发消息命令", async () => {
    const { seen } = await run({ userId: "ou_guest", guest: true });
    expect(seen[0].mode).toBe("channel");
    expect(seen[0].hasApprove).toBe(false);
    expect(seen[0].guest).toBe(true);
    expect(seen[0].system ?? "").not.toContain("im +messages-send");
  });

  it("绑定了需求的群（主人）：任务提示后面也带上发消息做法", async () => {
    const { seen } = await run({ chatId: "oc_req", conversationId: "feishu:oc_req" });
    expect(seen[0].mode).toBe("local");
    expect(seen[0].system).toContain("订单退款优化");
    expect(seen[0].system).toContain("当前群 ID：oc_req");
  });

  it("主人在单聊里：mode=local（能跑命令，要确认），也带发消息做法", async () => {
    const { seen } = await run({ isGroup: false, chatId: "oc_dm", conversationId: "feishu:oc_dm" });
    expect(seen[0].mode).toBe("local");
    expect(seen[0].hasApprove).toBe(true);
    expect(seen[0].system).toContain("当前群 ID：oc_dm");
  });
});
