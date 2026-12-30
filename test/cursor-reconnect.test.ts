import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describeMessage, friendlyConnError, isRetryable, sessionDel, sessionGet, sessionInfo, sessionSet, sessionsResetMemory, sessionSigFor, toolLineDelta, toolsetSig, withTimeout, RECONNECT_DELAYS } from "../src/models/cursor-sdk";
import { PROMPT_RULES_VERSION } from "../src/prompt/agent-safety";

const dirs: string[] = [];
function tmpFile(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "cursor-sessions-"));
  dirs.push(d);
  return path.join(d, "sub", "cursor-sessions.json");
}
afterEach(() => {
  sessionsResetMemory();
  for (const d of dirs.splice(0)) {
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {
      /* Windows 上临时目录偶尔占用，不影响结论 */
    }
  }
});

describe("isRetryable：只有连接 / 服务端临时问题才值得原地重连", () => {
  it("网络、超时、SDK 的「反复续跑没进展」算可重试", () => {
    expect(isRetryable("Agent turn stopped after repeated resume attempts made no progress")).toBe(true);
    expect(isRetryable(new Error("SDK agent.send 超时（120s）— network deadline exceeded"))).toBe(true);
    expect(isRetryable("read ECONNRESET")).toBe(true);
    expect(isRetryable("fetch failed")).toBe(true);
    expect(isRetryable("503 Service Unavailable")).toBe(true);
  });
  it("鉴权、额度、用户中断、空消息不重试", () => {
    expect(isRetryable("401 Unauthorized: invalid api key")).toBe(false);
    expect(isRetryable("quota exceeded")).toBe(false);
    expect(isRetryable("已中断")).toBe(false);
    expect(isRetryable("The operation was aborted due to timeout")).toBe(false);
    expect(isRetryable(undefined)).toBe(false);
    expect(isRetryable("")).toBe(false);
  });
  it("重连次数有上限", () => {
    expect(RECONNECT_DELAYS.length).toBeGreaterThan(0);
    expect(RECONNECT_DELAYS.length).toBeLessThanOrEqual(5);
  });
});

describe("会话存档：软件重启后还能接回", () => {
  it("写入后清掉内存（模拟重启），仍能从文件读到", () => {
    const f = tmpFile();
    sessionSet("t1|m|/repo", "agent-1", f);
    sessionsResetMemory();
    expect(sessionGet("t1|m|/repo", f)).toBe("agent-1");
  });
  it("没给文件时只在内存里记，清掉就没了", () => {
    sessionSet("k", "agent-2");
    expect(sessionGet("k")).toBe("agent-2");
    sessionsResetMemory();
    expect(sessionGet("k")).toBeUndefined();
  });
  it("删除会同时清掉文件里的记录", () => {
    const f = tmpFile();
    sessionSet("k", "agent-3", f);
    sessionDel("k", f);
    sessionsResetMemory();
    expect(sessionGet("k", f)).toBeUndefined();
  });
  it("超过 7 天的存档不再接回，写入时顺手清掉", () => {
    const f = tmpFile();
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, JSON.stringify({ old: { id: "agent-old", at: Date.now() - 8 * 24 * 3600 * 1000 } }));
    expect(sessionGet("old", f)).toBeUndefined();
    sessionSet("new", "agent-new", f);
    expect(Object.keys(JSON.parse(fs.readFileSync(f, "utf8")))).toEqual(["new"]);
  });
  it("存档文件损坏时当作没有，不抛错", () => {
    const f = tmpFile();
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, "{坏了");
    expect(sessionGet("k", f)).toBeUndefined();
    sessionSet("k", "agent-4", f);
    sessionsResetMemory();
    expect(sessionGet("k", f)).toBe("agent-4");
  });
  it("工具集签名：顺序无关、同集合同签名，不同集合不同签名", () => {
    expect(toolsetSig(["b", "a", "ask_user"])).toBe(toolsetSig(["ask_user", "a", "b"]));
    expect(toolsetSig(["a"])).not.toBe(toolsetSig(["a", "ask_user"]));
    expect(toolsetSig([])).not.toBe(toolsetSig(["a"]));
  });

  it("会话签名带规则版本：与旧存档签名（只有工具名）必然不同，老会话会被新开带全量新规则", () => {
    expect(sessionSigFor(true, ["x"])).toBe(toolsetSig(["ask_user", "x", `rules:${PROMPT_RULES_VERSION}`]));
    expect(sessionSigFor(true, ["x"])).not.toBe(toolsetSig(["ask_user", "x"]));
    expect(sessionSigFor(false, [])).toBe(toolsetSig([`rules:${PROMPT_RULES_VERSION}`]));
  });

  it("存档带工具集签名：重启后仍能读到", () => {
    const f = tmpFile();
    sessionSet("tk", "ag-t", f, "sig123");
    sessionsResetMemory();
    expect(sessionInfo("tk", f)).toMatchObject({ id: "ag-t", tools: "sig123" });
  });

  it("续接计数：同 id 反复记录递增，换 id 归零（会话轮换靠它判断）", () => {
    const f = tmpFile();
    sessionSet("rk", "ag-1", f);
    expect(sessionInfo("rk", f)).toMatchObject({ id: "ag-1", n: 0 });
    sessionSet("rk", "ag-1", f);
    sessionSet("rk", "ag-1", f);
    expect(sessionInfo("rk", f)).toMatchObject({ id: "ag-1", n: 2 });
    sessionsResetMemory();
    expect(sessionInfo("rk", f)).toMatchObject({ id: "ag-1", n: 2 });
    sessionSet("rk", "ag-2", f);
    expect(sessionInfo("rk", f)).toMatchObject({ id: "ag-2", n: 0 });
  });
});

describe("连接超时与连不上时的错误文案", () => {
  it("密钥交换连不上：说人话，且保留可重试标记", () => {
    const e = friendlyConnError(new Error("[unknown] Failed to connect to API key exchange endpoint: fetch failed"));
    expect(e.message).toContain("Cursor 服务暂时连不上");
    expect(e.message).toContain("fetch failed");
    expect(isRetryable(e)).toBe(true);
  });

  it("普通错误原样返回", () => {
    const orig = new Error("参数错误");
    expect(friendlyConnError(orig)).toBe(orig);
  });

  it("withTimeout：超时按连接超时报错（可重试），及时完成原样返回", async () => {
    await expect(withTimeout(new Promise(() => {}), 20, "续接 Cursor 会话")).rejects.toThrow(/connect timeout/);
    await expect(withTimeout(new Promise(() => {}), 20, "续接 Cursor 会话")).rejects.toSatisfy((e: Error) => isRetryable(e));
    await expect(withTimeout(Promise.resolve(42), 1000, "x")).resolves.toBe(42);
  });
});

describe("流静默豁免：工具正在跑（长命令）不算断线", () => {
  it("toolLineDelta：🔧 发起 +1、✓/✗ 结束 -1、其余 0", () => {
    expect(toolLineDelta('🔧 shell {"command":"mvn test"}')).toBe(1);
    expect(toolLineDelta("   ✓ shell → ok")).toBe(-1);
    expect(toolLineDelta("   ✗ shell 失败：boom")).toBe(-1);
    expect(toolLineDelta("正在思考")).toBe(0);
  });

  it("长命令全程：running 后计数>0（停滞看门狗豁免、不取消），完成行回来才归零", () => {
    const seen = new Set<string>();
    let open = 0;
    const feed = (m: Record<string, unknown>) => {
      for (const [line, kind] of describeMessage(m, seen)) {
        if (kind === "tool" || kind === "error") open = Math.max(0, open + toolLineDelta(line));
      }
    };
    feed({ type: "tool_call", call_id: "s1", name: "shell", status: "running", args: { command: "mvn test" } });
    expect(open).toBe(1); // 命令还在跑：这段时间的流静默不是断线，不能取消这一轮
    feed({ type: "tool_call", call_id: "s1", name: "shell", status: "completed", args: { command: "mvn test" }, result: "BUILD SUCCESS" });
    expect(open).toBe(0);
  });
});
