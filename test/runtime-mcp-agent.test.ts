import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config";
import { Runtime } from "../src/runtime";

/** 假的 MCP 管理器：一个已连接的服务、一个连接失败的服务 */
function fakeMcp() {
  const tool = (name: string, run: (a: any) => string) => ({ name, description: `[MCP · wk] ${name}`, risk: "read" as const, schema: { safeParse: (v: unknown) => ({ success: true, data: v ?? {} }) } as any, jsonSchema: { type: "object", properties: {} }, run: async (a: any) => run(a) });
  return {
    configure() {},
    async ensure() {},
    async dispose() {},
    tools: () => [tool("mcp__wk-create-data-mcp__create_lead", a => `造好了 ${JSON.stringify(a)}`), tool("mcp__wk-create-data-mcp__off", () => "x")],
    status: () => [
      { name: "wk-create-data-mcp", state: "ready", transport: "stdio", target: "x", tools: [] },
      { name: "other-mcp", state: "error", error: "spawn ENOENT", transport: "stdio", target: "x", tools: [] },
    ],
  } as any;
}

async function run(opts: { input: string; provider?: "agent" | "model"; disabledTools?: string[]; plugins?: any[]; pluginTexts?: string[] }) {
  let got: any;
  const rt = new Runtime(parseConfig({ traceDir: path.join(os.tmpdir(), "m-harness-test-mcp-agent"), defaultProvider: "ag" }), { mcp: fakeMcp(), extra: { tools: () => opts.plugins ?? [], prepare: async () => {} } });
  // 这个假后端模拟能接 hostTools 的外部 Agent（同 cursor-sdk）：能力要显式声明，没声明默认接不住
  const agent = { kind: "agent" as const, id: "ag", caps: { hostTools: true, ask: true, imagesInline: true, resume: true }, backend: { id: "ag", run: async (i: any) => ((got = i), { text: "好" }) } };
  (rt.registry as any).cache.set("ag", agent);
  await rt.runTask({ input: opts.input, provider: "ag", disabledTools: opts.disabledTools, approve: async () => true, ...(opts.pluginTexts ? { pluginTexts: opts.pluginTexts } : {}) });
  return got;
}

describe("外部 Agent 能用软件里配的 MCP", () => {
  it("已连接的 MCP 工具挂成自定义工具，并带上 find_tool", async () => {
    const got = await run({ input: "使用 wk-create-data-mcp 造一条线索" });
    expect(Object.keys(got.hostTools)).toEqual(expect.arrayContaining(["mcp__wk-create-data-mcp__create_lead", "find_tool"]));
    expect(await got.hostTools["mcp__wk-create-data-mcp__create_lead"].execute({ phone: "1" })).toContain("造好了");
  });

  it("提示里说明用法；点名的服务没连上时写明原因", async () => {
    const got = await run({ input: "用 other-mcp 查一下" });
    expect(got.prompt).toContain("find_tool");
    expect(got.prompt).toContain("other-mcp");
    expect(got.prompt).toContain("spawn ENOENT");
  });

  it("本对话里关掉的 MCP 工具不挂", async () => {
    const got = await run({ input: "随便聊聊", disabledTools: ["mcp__wk-create-data-mcp__off"] });
    expect(got.hostTools["mcp__wk-create-data-mcp__off"]).toBeUndefined();
    expect(got.hostTools["mcp__wk-create-data-mcp__create_lead"]).toBeDefined();
  });

  it("插件按需挂载时，外部 Agent 没被点名也挂全部启用插件（不用等下一轮）", async () => {
    const ptool = (name: string) => ({ name, description: `插件工具 ${name}`, risk: "write" as const, schema: { safeParse: (v: unknown) => ({ success: true, data: v ?? {} }) } as any, jsonSchema: { type: "object", properties: {} }, run: async () => "ok" });
    const got = await run({ input: "创建吧，在开发环境创建", pluginTexts: ["创建吧，在开发环境创建"], plugins: [ptool("plugin__io_dbx_xxljob-console__create_job"), ptool("plugin__io_dbx_ssh__ssh_exec")] });
    expect(Object.keys(got.hostTools)).toEqual(expect.arrayContaining(["plugin__io_dbx_xxljob-console__create_job", "plugin__io_dbx_ssh__ssh_exec"]));
    expect(got.prompt).not.toContain("未挂载的插件");
  });

  it("find_tool 能把没挂的、没连上的服务也找出来", async () => {
    const got = await run({ input: "随便聊聊" });
    const r = await got.hostTools.find_tool.execute({ query: "other" });
    expect(r).toContain("other-mcp（连接失败：spawn ENOENT）");
  });
});
