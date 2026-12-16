import { describe, expect, it } from "vitest";
import { AGENT_GUARDS } from "../src/prompt/agent-safety";
import { findToolHostTool } from "../src/prompt/mcp-scope";
import { buildFindResourcesTool } from "../src/prompt/resources";
import type { Tool } from "../src/core/types";

const t = (name: string, description = "") => ({ name, description, risk: "read", schema: { safeParse: (v: unknown) => ({ success: true, data: v }) } as any, run: async () => `${name} ok` }) as unknown as Tool;

const conns = [
  { name: "悟空测试", kind: "database", env: "测试", machine: "wk-test-pg", enabled: true },
  { name: "悟空测试机", kind: "server", env: "测试", machine: "10.0.0.8", enabled: true },
  { name: "老库（别用）", kind: "database", env: "旧", enabled: false },
];

const tool = buildFindResourcesTool({
  connections: () => conns,
  servers: () => [{ name: "feishu-mcp", state: "ready", tools: [{ name: "search-doc", description: "搜飞书文档" }] } as any],
  tools: () => [t("plugin__io_dbx_ssh__ssh_exec", "在服务器上执行命令、查日志"), t("plugin__acme_weather__get_weather", "查天气")],
  skills: () => [{ name: "ca-studio", description: "ca-studio 仓库开发约定" }],
  mounted: () => ["plugin__io_dbx_ssh__ssh_exec"],
});

const call = async (query?: string) => String(await tool.run({ query } as any, {} as any));

describe("find_resources：先自己在软件里找有没有现成的（连接 / 插件 / MCP / 技能）", () => {
  it("不带 query：列出已配连接（含类型 / 环境 / 是否启用）、插件工具（标已挂 / 未挂）、MCP 服务", async () => {
    const out = await call();
    expect(out).toContain("数据库 · 悟空测试（测试 / wk-test-pg）（启用中）");
    expect(out).toContain("服务器 · 悟空测试机（测试 / 10.0.0.8）（启用中）");
    expect(out).toContain("数据库 · 老库（别用）");
    expect(out).toContain("（已停用）");
    expect(out).toContain("plugin__io_dbx_ssh__ssh_exec（已挂载，可直接调）");
    expect(out).toContain("plugin__acme_weather__get_weather（未挂载）");
    expect(out).toContain("MCP 服务");
    expect(out).toContain("feishu-mcp：已连接，1 个工具");
    expect(out).toContain("use_skill");
  });

  it("带 query 只列匹配的；啥都没匹配上 → 明说没有 + 告诉用户缺什么、去哪配", async () => {
    const hit = await call("ssh 日志");
    expect(hit).toContain("plugin__io_dbx_ssh__ssh_exec");
    expect(hit).not.toContain("plugin__acme_weather__get_weather");
    const miss = await call("kafka");
    expect(miss).toContain("没有找到");
    expect(miss).toContain("设置 → 连接");
    expect(miss).toContain("插件中心");
    expect(miss).toContain("不要自己装客户端");
    // 技能只在带关键词时列
    expect(await call("ca-studio")).toContain("ca-studio 仓库开发约定");
  });

  it("外部 Agent 的 find_tool 也能查连接（同一份连接清单）", async () => {
    const ft = findToolHostTool({
      servers: () => [{ name: "feishu-mcp", state: "ready", tools: [] } as any],
      tools: () => [t("plugin__io_dbx_ssh__ssh_exec", "在服务器上执行命令")],
      skills: () => [],
      connections: () => conns,
      mounted: () => [],
    });
    const out = String(await ft.execute?.({ query: "悟空测试" }));
    expect(out).toContain("已配的连接");
    expect(out).toContain("悟空测试");
    expect(out).toContain("悟空测试机");
    expect(String(await ft.execute?.({ query: "kafka" }))).toContain("设置 → 连接");
  });

  it("提示词里明确要求：先自己找（load_tools / find_resources / find_tool），确实没有才说缺什么、去哪配", () => {
    expect(AGENT_GUARDS).toContain("先在软件里找有没有现成的");
    expect(AGENT_GUARDS).toContain("load_tools");
    expect(AGENT_GUARDS).toContain("find_resources");
    expect(AGENT_GUARDS).toContain("find_tool");
    expect(AGENT_GUARDS).toContain("设置 → 连接");
  });
});
