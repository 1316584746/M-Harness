import { describe, expect, it } from "vitest";
import { findToolHostTool, mcpNote, mentionsServer, scopeMcpTools } from "../src/prompt/mcp-scope";

const t = (name: string) => ({ name, description: `[MCP] ${name}`, risk: "read" }) as any;
const server = (name: string, state: any, tools: string[] = [], error?: string) => ({ name, state, error, transport: "stdio" as const, target: "x", tools: tools.map(n => ({ name: n, description: `desc ${n}`, risk: "read" as const, enabled: true })) });

describe("外部 Agent 的 MCP 工具", () => {
  it("点名服务时忽略大小写和 - _ 的差别，去掉 -mcp 后缀也认", () => {
    expect(mentionsServer("使用 wk-create-data-mcp 造数", "wk-create-data-mcp")).toBe(true);
    expect(mentionsServer("用 WK_CREATE_DATA 造数", "wk-create-data-mcp")).toBe(true);
    expect(mentionsServer("随便聊聊", "wk-create-data-mcp")).toBe(false);
  });

  it("查库类说法也算点名数据库服务：数据清洗 / 备份 / 表结构 → dbx（封顶时先保它）", () => {
    expect(mentionsServer("数据清洗的逻辑是什么，这两张表先备份一下", "dbx")).toBe(true);
    expect(mentionsServer("看下 crm_track_ext 的表结构和行数", "dbx")).toBe(true);
    expect(mentionsServer("今天天气不错", "dbx")).toBe(false);
  });

  it("中文叫法也算点名：飞书 / 云文档 → feishu-mcp，造数 → wk-create-data-mcp", () => {
    expect(mentionsServer("帮我看下这个飞书文档", "feishu-mcp")).toBe(true);
    expect(mentionsServer("把结论写进云文档", "feishu-mcp")).toBe(true);
    expect(mentionsServer("用飞书多维表格建个表", "feishu-mcp")).toBe(true);
    expect(mentionsServer("帮我造数据", "wk-create-data-mcp")).toBe(true);
    expect(mentionsServer("今天天气不错", "feishu-mcp")).toBe(false);
  });

  it("工具不多：已连接服务的 MCP 工具全挂，非 MCP 工具不处理", () => {
    const tools = [t("mcp__a__x"), t("mcp__b__y"), t("plugin__p__z"), t("git_repos")];
    const r = scopeMcpTools(tools, [server("a", "ready", ["x"]), server("b", "ready", ["y"])], ["随便聊聊"]);
    expect(r.keep.map(x => x.name)).toEqual(["mcp__a__x", "mcp__b__y"]);
    expect(r.dropped).toEqual([]);
  });

  it("工具太多：只挂点名的服务，其余记为没挂", () => {
    const many = Array.from({ length: 45 }, (_, i) => t(`mcp__big__t${i}`));
    const tools = [...many, t("mcp__small__s")];
    const servers = [server("big", "ready"), server("small", "ready", ["s"])];
    expect(scopeMcpTools(tools, servers, ["用 small 做点事"]).keep.map(x => x.name)).toEqual(["mcp__small__s"]);
    expect(scopeMcpTools(tools, servers, ["用 small 做点事"]).dropped).toEqual(["big"]);
    expect(scopeMcpTools(tools, servers, ["聊聊"]).keep).toEqual([]);
  });

  it("模型限额更严：超过 12 个就不闲聊全挂", () => {
    const tools = Array.from({ length: 15 }, (_, i) => t(`mcp__s${i}__t`));
    const servers = tools.map((_, i) => server(`s${i}`, "ready", ["t"]));
    expect(scopeMcpTools(tools, servers, ["聊聊"], 12).keep).toEqual([]);
    expect(scopeMcpTools(tools, servers, ["用 s3"], 12).keep.map(x => x.name)).toEqual(["mcp__s3__t"]);
  });

  it("点名的服务没连上 / 停用 / 工具都被关：说明原因", () => {
    const servers = [server("wk-create-data-mcp", "error", [], "spawn npx ENOENT\nstack"), server("off", "disabled"), server("quiet", "ready", ["q"])];
    const r = scopeMcpTools([], servers, ["使用 wk-create-data-mcp 和 off 和 quiet"]);
    expect(r.unavailable.map(u => u.server)).toEqual(["wk-create-data-mcp", "off", "quiet"]);
    expect(r.unavailable[0].why).toContain("spawn npx ENOENT");
    expect(r.unavailable[1].why).toContain("停用");
    expect(r.unavailable[2].why).toContain("被关掉");
    const note = mcpNote(r, r.keep);
    expect(note).toContain("find_tool");
    expect(note).toContain("wk-create-data-mcp");
  });

  it("find_tool：按服务名和工具名搜，写明连接状态和有没有挂给 Agent", async () => {
    const servers = [server("wk-create-data-mcp", "ready", ["create_lead"]), server("broken", "error", [], "boom")];
    const tool = findToolHostTool({ servers: () => servers as any, tools: () => [], skills: () => [{ name: "autotest", description: "自动测试" }], mounted: () => ["mcp__wk-create-data-mcp__create_lead"] });
    const a = await tool.execute({ query: "create" });
    expect(a).toContain("wk-create-data-mcp（已连接）");
    expect(a).toContain("已挂给你");
    const b = await tool.execute({ query: "broken" });
    expect(b).toContain("连接失败：boom");
    const c = await tool.execute({ query: "autotest" });
    expect(c).toContain("autotest");
    expect(await tool.execute({ query: "不存在的东西" })).toContain("没有找到");
  });
});
