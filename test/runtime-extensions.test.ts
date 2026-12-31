import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config";
import { Runtime, awaitPrepareBudget } from "../src/runtime";

let dir: string;
let srv: http.Server;
let last: any;
let port = 0;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "rt-"));
  last = undefined;
  srv = http.createServer((req, res) => {
    let raw = "";
    req.on("data", c => (raw += c));
    req.on("end", () => {
      last = JSON.parse(raw);
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "好的" } }], usage: { total_tokens: 1 } }));
    });
  });
  await new Promise<void>(r => srv.listen(0, "127.0.0.1", r));
  port = (srv.address() as any).port;
});
afterEach(async () => {
  srv.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("Runtime：规则 / 技能 / MCP 进入模型请求", () => {
  it("system 带上规则与技能目录，工具带上 MCP 工具和 use_skill", async () => {
    fs.writeFileSync(path.join(dir, "AGENTS.md"), "项目约定：回复末尾加【收到】");
    fs.mkdirSync(path.join(dir, "home", "skills", "review"), { recursive: true });
    fs.writeFileSync(path.join(dir, "home", "skills", "review", "SKILL.md"), "---\nname: review\ndescription: 代码审查\n---\n先看改动范围");
    const rt = new Runtime(
      parseConfig({
        defaultProvider: "fake",
        workspace: dir,
        traceDir: path.join(dir, "traces"),
        providers: { fake: { type: "openai-compat", baseURL: `http://127.0.0.1:${port}`, apiKey: "k", model: "m" } },
        rules: { items: [{ id: "1", content: "回复一律使用中文" }] },
        skills: { disabled: [], scanUserDirs: false },
        mcpServers: { echo: { command: process.execPath, args: [path.resolve("test/fixtures/mcp-echo.mjs")], disabledTools: ["boom"] } },
      }),
      { home: path.join(dir, "home") },
    );
    try {
      const r = await rt.runTask({ input: "你好" });
      expect(r.reason).toBe("final");
      const system = last.messages[0].content as string;
      expect(system).toContain("回复一律使用中文");
      expect(system).toContain("回复末尾加【收到】");
      expect(system).toContain("- review：代码审查");
      const tools = last.tools.map((t: any) => t.function.name);
      expect(tools).toContain("use_skill");
      expect(tools).toContain("mcp__echo__echo");
      expect(tools).not.toContain("mcp__echo__boom");
      // MCP 工具发给模型的是它自带的 JSON Schema
      const echo = last.tools.find((t: any) => t.function.name === "mcp__echo__echo");
      expect(echo.function.parameters.properties.text.type).toBe("string");
    } finally {
      await rt.dispose();
    }
  }, 60_000);

  it("停用的技能不会进入 system", async () => {
    fs.mkdirSync(path.join(dir, "home", "skills", "review"), { recursive: true });
    fs.writeFileSync(path.join(dir, "home", "skills", "review", "SKILL.md"), "---\nname: review\ndescription: 代码审查\n---\nx");
    const rt = new Runtime(
      parseConfig({
        defaultProvider: "fake",
        workspace: dir,
        traceDir: path.join(dir, "traces"),
        providers: { fake: { type: "openai-compat", baseURL: `http://127.0.0.1:${port}`, apiKey: "k", model: "m" } },
        skills: { disabled: ["review"], scanUserDirs: false },
      }),
      { home: path.join(dir, "home") },
    );
    await rt.runTask({ input: "你好" });
    expect(last.messages[0].content).not.toContain("review：代码审查");
    expect(last.tools.map((t: any) => t.function.name)).not.toContain("use_skill");
  });

  it("模型对话：pluginTexts 按需挂载，闲聊不塞无关插件工具", async () => {
    const plugin = (name: string) => ({
      name,
      description: name,
      risk: "read" as const,
      schema: { safeParse: (v: unknown) => ({ success: true, data: v ?? {} }) } as any,
      jsonSchema: { type: "object", properties: {} },
      run: async () => "ok",
    });
    const rt = new Runtime(
      parseConfig({
        defaultProvider: "fake",
        workspace: dir,
        traceDir: path.join(dir, "traces"),
        providers: { fake: { type: "openai-compat", baseURL: `http://127.0.0.1:${port}`, apiKey: "k", model: "m" } },
        skills: { disabled: [], scanUserDirs: false },
      }),
      {
        home: path.join(dir, "home"),
        extra: {
          tools: () => [plugin("plugin__io_dbx_ssh__ssh_exec"), plugin("plugin__io_github_nixing178_gitlab__gitlab_list_pipelines")],
          prepare: async () => {},
        },
      },
    );
    try {
      await rt.runTask({ input: "你好，随便聊聊", pluginTexts: ["你好，随便聊聊"] });
      const names = last.tools.map((t: any) => t.function.name);
      expect(names).not.toContain("plugin__io_dbx_ssh__ssh_exec");
      expect(names).not.toContain("plugin__io_github_nixing178_gitlab__gitlab_list_pipelines");
      expect(last.messages[0].content).toContain("【效率】");

      await rt.runTask({ input: "看下服务器上的日志", pluginTexts: ["看下服务器上的日志"] });
      const names2 = last.tools.map((t: any) => t.function.name);
      expect(names2).toContain("plugin__io_dbx_ssh__ssh_exec");
      expect(names2).not.toContain("plugin__io_github_nixing178_gitlab__gitlab_list_pipelines");
    } finally {
      await rt.dispose();
    }
  });
});

describe("awaitPrepareBudget：准备阶段总兜底（不许永远停在「准备中」）", () => {
  const never = () => new Promise<void>(() => {});

  it("预算内完成返回 true，挂死的准备到时切断返回 false", async () => {
    await expect(awaitPrepareBudget(Promise.resolve(), undefined, 1000)).resolves.toBe(true);
    await expect(awaitPrepareBudget(never(), undefined, 30)).resolves.toBe(false);
  });

  it("被停止立刻切断（不等满预算）；准备自己报错也算完事（内部已吞错）", async () => {
    const ac = new AbortController();
    const p = awaitPrepareBudget(never(), ac.signal, 60_000);
    ac.abort();
    await expect(p).resolves.toBe(false);
    await expect(awaitPrepareBudget(Promise.reject(new Error("x")), undefined, 1000)).resolves.toBe(true);
  });
});

describe("runTask 首事件硬界：准备永不返回也按错误收尾（桌面/自动化/群通道共用）", () => {
  it("extra.prepare 永远不返回时，硬界到时以明确错误结束本轮（不进主循环、不抛裸异常）", async () => {
    const rt = new Runtime(
      parseConfig({
        defaultProvider: "fake",
        workspace: dir,
        traceDir: path.join(dir, "traces"),
        providers: { fake: { type: "openai-compat", baseURL: `http://127.0.0.1:${port}`, apiKey: "k", model: "m" } },
        skills: { disabled: [], scanUserDirs: false },
      }),
      { prepareHardMs: 300, extra: { tools: () => [], prepare: () => new Promise<void>(() => {}) } as any },
    );
    const events: any[] = [];
    const t0 = Date.now();
    const r = await rt.runTask({ input: "在吗", emit: e => events.push(e) });
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(r.reason).toBe("error");
    expect(r.error).toContain("长时间无响应");
    expect(events.some(e => e.type === "agent_progress")).toBe(true);
    await rt.dispose();
  }, 10000);
});
