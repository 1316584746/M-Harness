import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { AcpClient, contentText } from "../src/models/acp-client";
import { acpAgent } from "../src/models/acp-agent";

/** 假子进程：用 EventEmitter 模拟 stdout/stderr/stdin */
function fakeChild() {
  const stdout = new EventEmitter() as EventEmitter & { setEncoding: () => void };
  const stderr = new EventEmitter() as EventEmitter & { setEncoding: () => void };
  const stdinChunks: string[] = [];
  const stdin = {
    writable: true,
    write(s: string) {
      stdinChunks.push(s);
      return true;
    },
  };
  const child = new EventEmitter() as any;
  child.stdout = stdout;
  child.stderr = stderr;
  child.stdin = stdin;
  child.pid = 4242;
  stdout.setEncoding = () => {};
  stderr.setEncoding = () => {};
  return { child, stdinChunks, stdout, stderr };
}

function parseSent(chunks: string[]) {
  return chunks.flatMap(c =>
    c
      .split("\n")
      .filter(Boolean)
      .map(l => JSON.parse(l)),
  );
}

describe("ACP 客户端", () => {
  it("contentText 能抽文本", () => {
    expect(contentText({ type: "text", text: "hi" })).toBe("hi");
    expect(contentText([{ text: "a" }, { text: "b" }])).toBe("ab");
  });

  it("initialize 不回应时短 RPC 超时拒绝（不等整轮时限），连接被关掉", async () => {
    const { child } = fakeChild();
    const spawnFn = vi.fn(() => child) as any;
    const client = new AcpClient({ command: "agy", args: ["acp"], spawnFn, handshakeTimeoutMs: 30 });
    await expect(client.start()).rejects.toThrow("connect timeout");
    expect(client.alive).toBe(false);
  });

  it("initialize → session/new → session/prompt，并自动允许 permission、收集文本", async () => {
    const { child, stdinChunks, stdout } = fakeChild();
    const spawnFn = vi.fn(() => child) as any;
    const client = new AcpClient({ command: "agy", args: ["acp"], spawnFn });

    const startP = client.start();
    // 等 initialize 写出
    await vi.waitFor(() => parseSent(stdinChunks).some((m: any) => m.method === "initialize"));
    const initReq = parseSent(stdinChunks).find((m: any) => m.method === "initialize");
    stdout.emit(
      "data",
      JSON.stringify({ jsonrpc: "2.0", id: initReq.id, result: { protocolVersion: 1, agentInfo: { name: "fake" }, authMethods: [] } }) + "\n",
    );
    await startP;

    const sessP = client.newSession("/tmp/proj");
    await vi.waitFor(() => parseSent(stdinChunks).some((m: any) => m.method === "session/new"));
    const newReq = parseSent(stdinChunks).find((m: any) => m.method === "session/new");
    expect(newReq.params.cwd).toBe("/tmp/proj");
    stdout.emit("data", JSON.stringify({ jsonrpc: "2.0", id: newReq.id, result: { sessionId: "sess_1" } }) + "\n");
    const sess = await sessP;
    expect(sess.sessionId).toBe("sess_1");

    const progress: Array<[string, string]> = [];
    const promptP = client.prompt("sess_1", "你好", (line, kind) => progress.push([line, kind]));
    await vi.waitFor(() => parseSent(stdinChunks).some((m: any) => m.method === "session/prompt"));
    const promptReq = parseSent(stdinChunks).find((m: any) => m.method === "session/prompt");

    // 权限请求 → 自动选 allow
    stdout.emit(
      "data",
      JSON.stringify({
        jsonrpc: "2.0",
        id: 99,
        method: "session/request_permission",
        params: { options: [{ optionId: "deny", name: "Deny", kind: "reject_once" }, { optionId: "allow", name: "Allow", kind: "allow_once" }] },
      }) + "\n",
    );
    await vi.waitFor(() => parseSent(stdinChunks).some((m: any) => m.id === 99 && m.result));
    const allow = parseSent(stdinChunks).find((m: any) => m.id === 99);
    expect(allow.result.outcome).toEqual({ outcome: "selected", optionId: "allow" });

    stdout.emit(
      "data",
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: "sess_1", update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "想一下" } } },
      }) + "\n",
    );
    stdout.emit(
      "data",
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: "sess_1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "世界" } } },
      }) + "\n",
    );
    stdout.emit("data", JSON.stringify({ jsonrpc: "2.0", id: promptReq.id, result: { stopReason: "end_turn" } }) + "\n");

    const r = await promptP;
    expect(r.text).toBe("世界");
    expect(progress.some(p => p[0] === "想一下" && p[1] === "thinking")).toBe(true);
    expect(progress.some(p => p[0] === "世界" && p[1] === "text")).toBe(true);
    client.close();
  });
});

describe("acpAgent 后端", () => {
  it("同一 sessionKey 续接；freshSession 重开", async () => {
    const starts: string[] = [];
    const prompts: string[] = [];
    let n = 0;

    const makeClient = () => {
      const id = `s${++n}`;
      starts.push(id);
      return {
        alive: true,
        start: async () => ({ agentInfo: { name: "t" }, authMethods: [] }),
        newSession: async () => ({ sessionId: id }),
        trySetModel: async () => {},
        prompt: async (_sid: string, text: string) => {
          prompts.push(text);
          return { text: `回:${text}`, stopReason: "end_turn" };
        },
        cancel: () => {},
        close: () => {
          (makeClient as any);
        },
      } as any;
    };

    const backend = acpAgent({
      id: "g",
      command: "agy",
      args: ["acp"],
      model: "gemini-3.8-flash",
      label: "Google Antigravity",
      connect: () => makeClient(),
    });

    const a = await backend.run({ prompt: "一", sessionKey: "c1", cwd: "/tmp", signal: new AbortController().signal });
    expect(a.text).toBe("回:一");
    expect(starts).toHaveLength(1);

    const b = await backend.run({
      prompt: "完整提示很长",
      resumePrompt: "二",
      sessionKey: "c1",
      cwd: "/tmp",
      signal: new AbortController().signal,
    });
    expect(b.text).toBe("回:二");
    expect(starts).toHaveLength(1);
    expect(prompts).toEqual(["一", "二"]);

    await backend.run({ prompt: "三", sessionKey: "c1", freshSession: true, cwd: "/tmp", signal: new AbortController().signal });
    expect(starts).toHaveLength(2);
  });
});
