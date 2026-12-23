import { describe, expect, it } from "vitest";
import { activeIndex, isAutoTurnText, plainSnippet, railItems, shouldCollapseRail, type RailTurn } from "../desktop/renderer/src/lib/turnRail";

const u = (id: string, text: string): RailTurn => ({ id, role: "user", text });
const a = (id: string, text: string, status: string = "done"): RailTurn => ({ id, role: "assistant", text, status });

describe("提问导航", () => {
  it("摘要去掉代码块和 markdown 记号并截断", () => {
    expect(plainSnippet("## 标题\n```js\nconst a=1\n```\n**加粗** 和 `code` 和 [链接](http://x)")).toBe("标题 加粗 和 code 和 链接");
    expect(plainSnippet("字".repeat(200), 10)).toBe("字".repeat(10) + "…");
  });

  it("每个用户提问一个条目，带紧跟的回答摘要", () => {
    const items = railItems([u("1", "第一问"), a("2", "答一"), u("3", "第二问"), a("4", "", "running"), u("5", "第三问")]);
    expect(items.map(i => i.ask)).toEqual(["第一问", "第二问", "第三问"]);
    expect(items[0]!.reply).toBe("答一");
    expect(items[1]!.reply).toBe("回答中…");
    expect(items[2]!.reply).toBe("");
  });

  it("系统自动发的轮次（补答）不算提问，不进时间线", () => {
    const sys: RailTurn = { id: "s1", role: "user", text: "系统补答：上一条只同步了产物，还没回答你的问题，这条在对话里补上。", auto: true };
    const items = railItems([u("1", "真问题"), a("2", "答"), sys, a("3", "补答")]);
    expect(items.map(i => i.ask)).toEqual(["真问题"]);
    // 旧版没有 auto 标记的补答原句也认得出来
    expect(isAutoTurnText("刚才那条光同步产物了，你的问题还没在对话里回答，这条补上——请只在对话里逐条回答，不要输出完整产物正文。")).toBe(true);
    expect(isAutoTurnText("（系统自动追问）上一条回复只给了产物全文……")).toBe(true);
    expect(isAutoTurnText("真问题？")).toBe(false);
    const legacy = railItems([u("1", "真问题"), a("2", "答"), u("3", "刚才那条光同步产物了，你的问题还没在对话里回答，这条补上——"), a("4", "补答")]);
    expect(legacy.map(i => i.ask)).toEqual(["真问题"]);
  });

  it("问数超过 24 才折叠：以内保持一问一根（再多刻度就糊成虚线），超过收成脊 + 展开列表", () => {
    expect(shouldCollapseRail(2)).toBe(false);
    expect(shouldCollapseRail(24)).toBe(false);
    expect(shouldCollapseRail(25)).toBe(true);
    expect(shouldCollapseRail(200)).toBe(true);
  });

  it("当前所在：最后一个顶部已滚过视口顶部的提问", () => {
    expect(activeIndex([100, 600, 1200], 0)).toBe(0);
    expect(activeIndex([-900, -300, 400], 0)).toBe(1);
    expect(activeIndex([-900, -300, 60], 0)).toBe(2); // 贴近顶部（80px 内）也算
    expect(activeIndex([], 0)).toBe(0);
  });
});
