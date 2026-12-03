import { describe, expect, it } from "vitest";
import { builtinPrompt, SERVICES_PROMPT } from "../desktop/renderer/src/lib/actionPrompts";

describe("自带动作提示词", () => {
  it("业务分析、方案设计都附上《服务识别方法》，别的动作不附", () => {
    expect(SERVICES_PROMPT).toContain("服务识别方法");
    expect(builtinPrompt("analysis")).toContain("全仓库关键词扫描");
    expect(builtinPrompt("plan")).toContain("全仓库关键词扫描");
    for (const id of ["build", "review", "dev", "ship", "release"]) expect(builtinPrompt(id)).not.toContain("服务识别方法");
  });

  it("业务分析产物里有「涉及的服务」，方案设计 1.3 有「PRD 要求 → 落点服务」", () => {
    expect(builtinPrompt("analysis")).toContain("## 6. 涉及的服务");
    expect(builtinPrompt("plan")).toContain("PRD 要求 → 落点服务");
    expect(builtinPrompt("plan")).toContain("1.4 业务边界");
  });

  it("方案设计要求高亮本期改动、每个核心方法一张图", () => {
    const p = builtinPrompt("plan");
    expect(p).toContain("classDef added");
    expect(p).toContain("classDef changed");
    expect(p).toContain("每个核心方法单独一张流程图");
  });
});
