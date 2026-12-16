import { describe, expect, it } from "vitest";
import { incidentPrompt, looksLikeIncident } from "../src/prompt/incident";

describe("线上问题排查提示", () => {
  it("像排查线上问题的话才触发", () => {
    expect(looksLikeIncident("帮我看一下，为什么这几个学员到现在学习群还没有交接成功\n学号：DR03YY")).toBe(true);
    expect(looksLikeIncident("线上这个接口报错了，帮我查下日志")).toBe(true);
    expect(looksLikeIncident("traceId abc123 超时")).toBe(true);
    expect(looksLikeIncident("继续", "为什么订单没生成")).toBe(true);
    expect(looksLikeIncident("给用户表加一个昵称字段")).toBe(false);
    expect(looksLikeIncident("把 README 的安装步骤改一下")).toBe(false);
    expect(looksLikeIncident(undefined)).toBe(false);
  });

  it("回复要精简：固定四段（结论 → 分析 → 证据 → 要改的地方），影响范围/待确认一行带过，不写报告式大节", () => {
    const p = incidentPrompt();
    for (const k of ["不要列「可能原因」让用户自己去查", "默认只读", "结论", "分析", "证据", "要改的地方", "30 行以内"]) expect(p).toContain(k);
    // 以前报告式的 8 个固定大节不要了
    for (const k of ["数据源状态", "排除项", "一张表，每个对象一行", "建议下一步"]) expect(p).not.toContain(k);
  });
});
