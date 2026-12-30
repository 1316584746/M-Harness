import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AGENT_EFFICIENCY } from "../src/prompt/agent-safety";
import { runCommand } from "../src/tools/builtin";

const prompt = (name: string) => fs.readFileSync(path.resolve(process.cwd(), "desktop/renderer/src/prompts", name), "utf8");

describe("提测校验不提速的老坑：180s 上限 + 反复重试 + 干等", () => {
  it("run_command 的 timeoutSec 上限提到 600（慢编译一次跑完，不用撞超时反复重试）", () => {
    const schema = runCommand.schema as any;
    expect(schema.safeParse({ command: "echo hi", timeoutSec: 600 }).success).toBe(true);
    expect(schema.safeParse({ command: "echo hi", timeoutSec: 601 }).success).toBe(false);
    expect(runCommand.description).toContain("最长 600 秒");
  });

  it("提测（ship）校验步骤：给足 timeoutSec、超时别原地重试、别用 more 管道 / Invoke-WebRequest", () => {
    const s = prompt("action-ship.md");
    expect(s).toContain("timeoutSec: 300~600");
    expect(s).toContain("被超时就换办法，别原地重试");
    expect(s).toContain("Start-Sleep 120");
    expect(s).toContain("`| more`");
    expect(s).toContain("curl -s --max-time 20");
  });

  it("提测节点改代码不自动发测试：群通知只认用户明确提测，追问改代码只写产物不发群", () => {
    const s = prompt("action-ship.md");
    expect(s).toContain("仅限用户明确提测的这一轮");
    expect(s).toContain("不算提测交卷");
    expect(s).toContain("不要往群里发通知、不要 @ 测试或任何人");
    const task = fs.readFileSync(path.resolve(process.cwd(), "desktop/renderer/src/pages/Task.tsx"), "utf8");
    expect(task).toContain("往群里发消息只发用户明确要求发的");
  });

  it("群通知只给 MR 链接、不展开原因（修复类通知同样，原因写产物不写群通知）", () => {
    const s = prompt("action-ship.md");
    expect(s).toContain("只给 MR 链接，不展开原因");
    expect(s).toContain("修复类通知");
    expect(s).toContain("原因写进产物和对话回复里");
  });

  it("群通知发送结果不明（超时/断连）先查群再重发，明确报错不空重试", () => {
    const s = prompt("action-ship.md");
    expect(s).toContain("结果不明");
    expect(s).toContain("先去群里看一眼确认没发出去");
    expect(s).toContain("明确报错");
  });

  it("联调（dev）不跑编译 / 单测（只沿用进行开发的结果），不会像提测那样卡在编译上", () => {
    const s = prompt("action-dev.md");
    expect(s).toContain("联调不跑编译 / 单测（沿用「进行开发」那一步的结果");
    expect(s).not.toContain("mvn compile -pl");
    expect(AGENT_EFFICIENCY).toContain("timeoutSec` 一次给足（最长 600 秒）");
    expect(AGENT_EFFICIENCY).toContain("别 `Start-Sleep 120` 干等");
  });
});
