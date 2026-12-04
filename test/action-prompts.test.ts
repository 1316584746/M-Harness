import { describe, expect, it } from "vitest";
import { builtinPrompt, SERVICES_PROMPT } from "../desktop/renderer/src/lib/actionPrompts";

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
});
