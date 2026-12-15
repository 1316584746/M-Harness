import { describe, expect, it } from "vitest";
import { CHAT_BUDGET, isStatusCheck, REVISE_CHAT_BUDGET, skipPluginsFor, STATUS_CHECK_BUDGET, toolBudgetFor } from "../desktop/renderer/src/lib/budget";

describe("内置步骤不挂插件工具", () => {
  it("分析 / 方案 / 开发 / CR / 联调 / 提测 / 上线检查都不挂", () => {
    for (const id of ["analysis", "plan", "build", "review", "dev", "ship", "release"]) expect(skipPluginsFor(id)).toBe(true);
  });

  it("自定义动作和自由对话照旧挂（用户可能真要查库、连服务器）", () => {
    expect(skipPluginsFor("my-custom-action")).toBe(false);
    expect(skipPluginsFor(undefined)).toBe(false);
    expect(skipPluginsFor("")).toBe(false);
  });

  it("探索预算的设置不受影响", () => {
    expect(toolBudgetFor("plan")).toBe(50);
    expect(toolBudgetFor("dev")).toBeUndefined();
  });

  it("改稿模式预算压到约四成，避免整仓重探", () => {
    expect(toolBudgetFor("plan", "revise")).toBe(20);
    expect(toolBudgetFor("analysis", "revise")).toBe(15); // 35*0.4=14 → 下限 15
    expect(toolBudgetFor("dev", "revise")).toBeUndefined();
  });

  it("短确认「都修改了？」等识别为 status check", () => {
    expect(isStatusCheck("都修改了？")).toBe(true);
    expect(isStatusCheck("改完了吗")).toBe(true);
    expect(isStatusCheck("都改了")).toBe(true);
    expect(isStatusCheck("1) confirmed 和 confirm 能不能统一？")).toBe(false);
    expect(STATUS_CHECK_BUDGET).toBeLessThan(CHAT_BUDGET);
    expect(REVISE_CHAT_BUDGET).toBeLessThanOrEqual(CHAT_BUDGET);
  });
});
