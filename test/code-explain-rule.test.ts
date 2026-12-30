import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AGENT_GUARDS } from "../src/prompt/agent-safety";

const build = fs.readFileSync(path.resolve(process.cwd(), "desktop/renderer/src/prompts/action-build.md"), "utf8");

describe("AI 写代码要自己讲解：执行流程 / 边界条件 / 异常分支用自然语言复述", () => {
  it("通用守则（AGENT_GUARDS）：交付代码时自己讲一遍，三个维度都要对着实际代码说", () => {
    expect(AGENT_GUARDS).toContain("自己写的代码交付时自己讲一遍");
    expect(AGENT_GUARDS).toContain("执行流程（入口→关键步骤→出口/返回）");
    expect(AGENT_GUARDS).toContain("边界条件");
    expect(AGENT_GUARDS).toContain("异常分支");
    expect(AGENT_GUARDS).toContain("失败后数据处于什么状态");
    // 小改动不许长篇大论，没涉及的维度写「无」不硬编
    expect(AGENT_GUARDS).toContain("没有涉及的维度写「无」不要硬编");
  });

  it("进行开发（build）改动记录模板里有「代码讲解」一节，按文件/方法逐个讲", () => {
    expect(build).toContain("## 代码讲解（自己写的代码自己讲一遍）");
    expect(build).toContain("**执行流程**（入口→关键步骤→出口/返回）");
    expect(build).toContain("**边界条件**");
    expect(build).toContain("**异常分支**");
    expect(build).toContain("失败后数据处于什么状态");
  });
});
