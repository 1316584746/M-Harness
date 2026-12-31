import { describe, expect, it } from "vitest";
import { ACTION_ATTACH, builtinPrompt, SERVICES_PROMPT } from "../desktop/renderer/src/lib/actionPrompts";
import { BUILTIN_STEPS } from "../desktop/renderer/src/lib/actionSteps";

describe("动作附带项标记化（单一来源）", () => {
  it("BUILTIN_STEPS 的 attach/upstream 标记与 ACTION_ATTACH 一致，不再各维护一份名单", () => {
    for (const s of BUILTIN_STEPS) {
      expect(s.attachServices).toBe(ACTION_ATTACH[s.id]?.attachServices);
      expect(s.attachAlibaba).toBe(ACTION_ATTACH[s.id]?.attachAlibaba);
      expect(s.upstream).toEqual(ACTION_ATTACH[s.id]?.upstream);
    }
    expect(BUILTIN_STEPS.find(s => s.id === "ship")!.upstream).toContain("review");
    expect(BUILTIN_STEPS.find(s => s.id === "analysis")!.upstream).toEqual([]);
  });
});

describe("自带动作提示词", () => {
  it("业务分析、方案设计都附上《服务识别方法》，别的动作不附", () => {
    expect(SERVICES_PROMPT).toContain("服务识别方法");
    expect(builtinPrompt("analysis")).toContain("全仓库关键词扫描");
    expect(builtinPrompt("plan")).toContain("全仓库关键词扫描");
    for (const id of ["build", "review", "dev", "ship", "release"]) expect(builtinPrompt(id)).not.toContain("服务识别方法");
  });

  it("业务分析产物里有「涉及的服务」，方案设计有 1.3 / 1.4", () => {
    expect(builtinPrompt("analysis")).toContain("## 6. 涉及的服务");
    expect(builtinPrompt("plan")).toContain("1.3 涉及服务");
    expect(builtinPrompt("plan")).toContain("1.4 业务边界");
  });

  it("需求覆盖：拆需求清单、1.5 覆盖矩阵、新增设计不许留空", () => {
    const p = builtinPrompt("plan");
    expect(p).toContain("拆出需求清单");
    expect(p).toContain("1.5 需求覆盖矩阵");
    expect(p).toContain("需求覆盖是交付门槛");
    expect(p).toContain("不允许因为现有代码里没有，就把一条 PRD 要求留成空白");
    expect(builtinPrompt("analysis")).toContain("PRD 要读全");
  });

  it("现状对照：当前系统能力和不兼容点，且不兼容点必须有兼容策略", () => {
    const p = builtinPrompt("plan");
    expect(p).toContain("1.6 当前系统能力与不兼容点");
    expect(p).toContain("兼容策略");
    expect(p).toContain("不兼容点不许只列不处理");
    const a = builtinPrompt("analysis");
    expect(a).toContain("当前系统能力概览");
    expect(a).toContain("不兼容 / 冲突点");
  });

  it("方案设计要求高亮本期改动、每个核心方法一张图", () => {
    const p = builtinPrompt("plan");
    expect(p).toContain("classDef added");
    expect(p).toContain("classDef changed");
    expect(p).toContain("每个核心方法单独一张流程图");
  });

  it("业务拿不准、先确认再写入：必须先问，确认前不改产物", () => {
    const plan = builtinPrompt("plan");
    expect(plan).toContain("迁移过来对不上订单的数据怎么处理");
    expect(plan).toContain("不要输出完整方案、不要改左侧产物");
    expect(plan).toContain("没调用提问、用户也没回答，不能当成跳过");
    const analysis = builtinPrompt("analysis");
    expect(analysis).toContain("对不上关联单据的数据怎么处理");
    expect(analysis).toContain("没问过，不能当成用户已经确认");
    expect(plan).toContain("业务口径、数据怎么处理");
    expect(plan).toContain("必须在对话回复里直接回答");
    expect(plan).toContain("每个问题都要回答");
  });
});
