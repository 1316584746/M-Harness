import { describe, expect, it } from "vitest";
import { applySlash, buildSlashItems, fillSlashPick, filterSlash, slashQuery } from "../desktop/renderer/src/lib/slash";

const src = {
  actions: [
    { id: "a1", name: "写周报", prompt: "请根据以下内容写周报：{{input}}（用中文）" },
    { id: "a2", name: "藏起来的", prompt: "x", hidden: true },
  ],
  skills: [
    { name: "autotest", description: "为 Java 接口自动生成测试", enabled: true },
    { name: "old-skill", description: "停用的", enabled: false },
  ],
  mcp: [
    { name: "wk-create-data-mcp", state: "ready", tools: [{ name: "create_lead", desc: "造线索", enabled: true }, { name: "off", desc: "关了", enabled: false }] },
    { name: "broken", state: "error", error: "spawn ENOENT\nstack", tools: [] },
  ],
};

describe("输入 / 的候选菜单", () => {
  it("只在开头或空白后的 / 触发，路径里的斜杠不触发", () => {
    expect(slashQuery("/")).toEqual({ start: 0, query: "" });
    expect(slashQuery("帮我看下\n/aut")).toEqual({ start: 5, query: "aut" });
    expect(slashQuery("src/runtime.ts")).toBeNull();
    expect(slashQuery("/skill 后面又有字")).toBeNull();
  });

  it("没有关键词：动作 + 技能 + MCP 服务，隐藏的动作、停用的技能、MCP 工具都不列", () => {
    const items = filterSlash(buildSlashItems(src, ""), "");
    expect(items.map(i => i.key)).toEqual(["a:a1", "s:autotest", "m:wk-create-data-mcp", "m:broken"]);
  });

  it("没连上的 MCP 服务也列出来，并写明原因", () => {
    const b = buildSlashItems(src, "").find(i => i.key === "m:broken")!;
    expect(b.note).toContain("连接失败");
    expect(b.desc).toContain("spawn ENOENT");
    expect(b.desc).not.toContain("stack");
  });

  it("有关键词：按名字前缀 > 包含 > 说明排序，并带上 MCP 工具（被关掉的不带）", () => {
    const all = buildSlashItems(src, "create");
    const r = filterSlash(all, "create");
    expect(r.map(i => i.key)).toEqual(["m:wk-create-data-mcp", "t:mcp__wk-create-data-mcp__create_lead"]);
    expect(filterSlash(all, "造线索").map(i => i.key)).toEqual(["t:mcp__wk-create-data-mcp__create_lead"]);
    expect(filterSlash(all, "测试").map(i => i.key)).toEqual(["s:autotest"]);
  });

  it("名字里的 - _ 空格不影响匹配", () => {
    expect(filterSlash(buildSlashItems(src, "wkcreate"), "wkcreate").some(i => i.key === "m:wk-create-data-mcp")).toBe(true);
  });

  it("选中后去掉 /xxx，挂芯片；发送时再把模板和指令拼起来", () => {
    const [action] = filterSlash(buildSlashItems(src, ""), "周报");
    const r = applySlash("先说一句\n/周报", 5, action);
    expect(r.text).toBe("先说一句\n");
    expect(r.pick.name).toBe("写周报");
    expect(r.pick.kind).toBe("action");
    expect(r.pick.key.startsWith("a:")).toBe(true);
    expect(r.pick.insert).toContain("{{input}}");
    expect(fillSlashPick(r.pick, "本周完成了登录")).toBe("请根据以下内容写周报：本周完成了登录（用中文）");

    const skill = filterSlash(buildSlashItems(src, ""), "autotest")[0];
    const s = applySlash("/autotest", 0, skill);
    expect(s.text).toBe("");
    expect(s.pick.name).toBe("autotest");
    expect(fillSlashPick(s.pick, "给 UserAPI 写测试")).toContain("请使用技能「autotest」");
    expect(fillSlashPick(s.pick, "给 UserAPI 写测试")).toContain("给 UserAPI 写测试");
  });

  it("选 MCP 服务：芯片里记住模板，发送时点名服务和工具前缀", () => {
    const m = filterSlash(buildSlashItems(src, "wk"), "wk")[0];
    const r = applySlash("/wk", 0, m);
    expect(r.text).toBe("");
    expect(r.pick.name).toBe("wk-create-data-mcp");
    const sent = fillSlashPick(r.pick, "造一条线索");
    expect(sent).toContain("MCP 服务「wk-create-data-mcp」");
    expect(sent).toContain("mcp__wk-create-data-mcp__");
    expect(sent).toContain("造一条线索");
  });
});
