import { describe, expect, it } from "vitest";
import { capToolGroups } from "../src/runtime";
import { toolsTokens } from "../src/core/context";
import type { Tool } from "../src/core/types";

const tool = (name: string, descChars: number): Tool =>
  ({
    name,
    description: "x".repeat(descChars),
    schema: {} as any,
    risk: "read",
    run: async () => "",
  }) as Tool;

describe("工具定义（API tools）也受预算约束", () => {
  const tools = [
    tool("read_file", 100),
    tool("mcp__feishu-mcp__fetch-doc", 3000),
    tool("mcp__feishu-mcp__create-doc", 3000),
    tool("mcp__wk-create-data-mcp__factory_list", 2000),
    tool("plugin__io_dbx_ssh__ssh_exec", 2000),
    tool("plugin__io_dbx_ssh__sftp_read", 2000),
    tool("plugin__grafana__query", 2000),
  ];

  it("按组封顶：装不下的整组不挂，并回报组名", () => {
    const budget = toolsTokens([tools[0], tools[1], tools[2], tools[3]]);
    const r = capToolGroups(tools, budget + 100);
    // feishu-mcp + wk-create-data-mcp 在预算内；SSH 整组装不下 → 整组丢
    expect(r.kept.map(t => t.name)).toContain("mcp__feishu-mcp__fetch-doc");
    expect(r.kept.map(t => t.name)).toContain("mcp__wk-create-data-mcp__factory_list");
    expect(r.kept.map(t => t.name)).not.toContain("plugin__io_dbx_ssh__ssh_exec");
    expect(r.dropped.map(t => t.name)).toEqual(["plugin__io_dbx_ssh__ssh_exec", "plugin__io_dbx_ssh__sftp_read", "plugin__grafana__query"]);
    expect(r.droppedGroups).toEqual(["io_dbx_ssh", "grafana"]);
  });

  it("keepFirst：排第一的组超预算也挂上，后面的组仍按预算丢；不带此选项时第一组也丢", () => {
    const tools2 = [tool("plugin__io_dbx_xxljob-console__create", 4000), tool("plugin__io_dbx_xxljob-console__list", 4000), tool("plugin__io_dbx_ssh__ssh_exec", 4000)];
    const r = capToolGroups(tools2, 10, { keepFirst: true });
    expect(r.kept.map(t => t.name)).toEqual(["plugin__io_dbx_xxljob-console__create", "plugin__io_dbx_xxljob-console__list"]);
    expect(r.droppedGroups).toEqual(["io_dbx_ssh"]);
    expect(capToolGroups(tools2, 10).kept).toHaveLength(0);
  });

  it("预算充足时原样保留", () => {
    const r = capToolGroups(tools, 1_000_000);
    expect(r.kept).toHaveLength(tools.length);
    expect(r.dropped).toHaveLength(0);
  });
});
