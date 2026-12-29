import { describe, expect, it } from "vitest";
import { activeIndex, fmtClock, fmtDayLabel, groupRailItems, isAutoTurnText, plainSnippet, railBuckets, railItems, type RailItem, type RailTurn } from "../desktop/renderer/src/lib/turnRail";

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

  it("条目带时间和较完整原文：用户轮时间优先，没有就用回答轮的", () => {
    const t0 = new Date(2026, 11, 24, 16, 24).getTime();
    const items = railItems([
      { id: "1", role: "user", text: "长问题" + "字".repeat(100) },
      { id: "2", role: "assistant", text: "答", startedAt: t0 },
      { id: "3", role: "user", text: "第二问", startedAt: t0 + 60000 },
      { id: "4", role: "assistant", text: "答二" },
      { id: "5", role: "user", text: "第三问" },
    ]);
    expect(items[0]!.at).toBe(t0);
    expect(items[1]!.at).toBe(t0 + 60000);
    expect(items[2]!.at).toBe(0);
    expect(items[0]!.text.length).toBeGreaterThan(items[0]!.ask.length);
  });

  it("时钟与日期标签：今天 / 昨天 / 日期，零点补齐", () => {
    const now = new Date(2026, 11, 25, 9, 45).getTime();
    expect(fmtClock(new Date(2026, 11, 24, 16, 24).getTime())).toBe("16:24");
    expect(fmtClock(new Date(2026, 11, 24, 9, 5).getTime())).toBe("09:05");
    expect(fmtClock(0)).toBe("--:--");
    expect(fmtDayLabel(new Date(2026, 11, 25, 0, 1).getTime(), now)).toBe("今天");
    expect(fmtDayLabel(new Date(2026, 11, 24, 23, 59).getTime(), now)).toBe("昨天");
    expect(fmtDayLabel(new Date(2026, 11, 20, 12, 0).getTime(), now)).toBe("12月20日");
    expect(fmtDayLabel(0, now)).toBe("");
  });

  it("按天分组：连续同日一组，保留全局下标，无时间的无分组头", () => {
    const item = (id: string, at: number): RailItem => ({ id, ask: id, text: id, reply: "", at });
    const now = new Date(2026, 11, 25, 9, 45).getTime();
    const groups = groupRailItems([
      item("a", new Date(2026, 11, 24, 16, 24).getTime()),
      item("b", new Date(2026, 11, 24, 17, 0).getTime()),
      item("c", new Date(2026, 11, 25, 9, 38).getTime()),
      item("d", 0),
    ], now);
    expect(groups.map(g => g.label)).toEqual(["昨天", "今天", ""]);
    expect(groups[0]!.rows.map(r => r.idx)).toEqual([0, 1]);
    expect(groups[1]!.rows.map(r => r.item.id)).toEqual(["c"]);
    expect(groups[2]!.rows.map(r => r.item.id)).toEqual(["d"]);
  });

  it("刻度槽位：问不多时一问一槽；几百问时分组不超上限且区间连续覆盖（不糊成整条）", () => {
    const item = (id: string): RailItem => ({ id, ask: id, text: id, reply: "", at: 0 });
    const few = [item("a"), item("b"), item("c")];
    expect(railBuckets(few).map(b => [b.start, b.end, b.item.id])).toEqual([
      [0, 1, "a"],
      [1, 2, "b"],
      [2, 3, "c"],
    ]);
    const many = Array.from({ length: 357 }, (_, i) => item(`q${i}`));
    const bs = railBuckets(many);
    expect(bs.length).toBeLessThanOrEqual(64);
    expect(bs[0]!.start).toBe(0);
    expect(bs[bs.length - 1]!.end).toBe(357);
    for (let i = 1; i < bs.length; i++) expect(bs[i]!.start).toBe(bs[i - 1]!.end);
    expect(bs[0]!.item.id).toBe("q0");
    expect(railBuckets(many, 40).length).toBeLessThanOrEqual(40);
    expect(railBuckets([])).toEqual([]);
  });

  it("当前所在：最后一个顶部已滚过视口顶部的提问", () => {
    expect(activeIndex([100, 600, 1200], 0)).toBe(0);
    expect(activeIndex([-900, -300, 400], 0)).toBe(1);
    expect(activeIndex([-900, -300, 60], 0)).toBe(2); // 贴近顶部（80px 内）也算
    expect(activeIndex([], 0)).toBe(0);
  });
});
