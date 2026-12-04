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

  it("要求自己查完再下结论、逐对象写结论、查范围、列排除项、时间线、待确认、数据源状态、下一步和自检", () => {
    const p = incidentPrompt();
    for (const k of ["不要列「可能原因」让用户自己去查", "每个对象一行", "影响范围", "排除项", "时间线", "待确认", "数据源状态", "建议下一步", "写结论前自检", "默认只读"]) expect(p).toContain(k);
  });
});
