import { describe, expect, it } from "vitest";
import { countLines, isBigText, makePaste, pasteBlock, pasteMeta, pasteTitle } from "../desktop/renderer/src/lib/pasteCore";

describe("大文本粘贴", () => {
  it("短文本不收，长文本或很多行才收", () => {
    expect(isBigText("你好")).toBe(false);
    expect(isBigText("a".repeat(1499))).toBe(false);
    expect(isBigText("a".repeat(1500))).toBe(true);
    expect(isBigText(Array.from({ length: 19 }, () => "x").join("\n"))).toBe(false);
    expect(isBigText(Array.from({ length: 20 }, () => "x").join("\n"))).toBe(true);
  });

  it("数行数兼容 \\r\\n", () => {
    expect(countLines("a\r\nb\r\nc")).toBe(3);
    expect(countLines("")).toBe(0);
  });

  it("卡片标题取第一行非空文字，太长截断", () => {
    expect(pasteTitle("\n\n# 动作：方案设计（plan）\n正文")).toBe("# 动作：方案设计（plan）");
    expect(pasteTitle("a".repeat(100))).toBe("a".repeat(60) + "…");
    expect(pasteTitle("   \n  ")).toBe("粘贴的文本");
  });

  it("卡片说明", () => {
    const p = makePaste("x\n".repeat(86) + "y".repeat(3000), "p1");
    expect(pasteMeta(p)).toMatch(/字 · 87 行$/);
  });

  it("发给模型的内容带全文；没有粘贴时为空", () => {
    expect(pasteBlock(undefined)).toBe("");
    expect(pasteBlock([])).toBe("");
    const out = pasteBlock([makePaste("第一行\n第二行", "p1")]);
    expect(out).toContain("第一行\n第二行");
    expect(out).toContain("用户粘贴的文本：第一行");
    expect(out.startsWith("\n\n")).toBe(true);
  });
});
