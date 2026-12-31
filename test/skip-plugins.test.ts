import { describe, expect, it } from "vitest";
import { isStatusCheck, skipPluginsFor } from "../desktop/renderer/src/lib/budget";
import { BUILTIN_STEPS } from "../desktop/renderer/src/lib/actionSteps";

describe("内置步骤不挂插件工具", () => {
  it("所有内置步骤都不挂（认 actionSteps 名单，新增内置步自动覆盖）", () => {
    for (const b of BUILTIN_STEPS) expect(skipPluginsFor(b.id)).toBe(true);
  });

  it("自定义动作和自由对话照旧挂（用户可能真要查库、连服务器）", () => {
    expect(skipPluginsFor("my-custom-action")).toBe(false);
    expect(skipPluginsFor(undefined)).toBe(false);
    expect(skipPluginsFor("")).toBe(false);
  });

  it("短确认「都修改了？」等识别为 status check", () => {
    expect(isStatusCheck("都修改了？")).toBe(true);
    expect(isStatusCheck("改完了吗")).toBe(true);
    expect(isStatusCheck("都改了")).toBe(true);
    expect(isStatusCheck("1) confirmed 和 confirm 能不能统一？")).toBe(false);
  });
});
