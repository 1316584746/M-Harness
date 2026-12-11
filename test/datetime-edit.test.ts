import { describe, expect, it } from "vitest";
import { dtKind, formatDt, monthGrid, nowDt, parseDt, shiftMonth } from "../desktop/renderer/src/lib/dateTimeEdit";

describe("日期 / 时间字段编辑", () => {
  it("字段类型 → 选择器种类", () => {
    expect(dtKind("timestamp")).toBe("datetime");
    expect(dtKind("timestamp without time zone")).toBe("datetime");
    expect(dtKind("timestamptz")).toBe("datetime");
    expect(dtKind("datetime(3)")).toBe("datetime");
    expect(dtKind("DATE")).toBe("date");
    expect(dtKind("time")).toBe("time");
    expect(dtKind("time without time zone")).toBe("time");
    for (const t of ["varchar", "int", "year", "interval", "bigint", ""]) expect(dtKind(t)).toBeUndefined();
  });

  it("解析 / 格式化：小数秒和时区原样保留", () => {
    const v = parseDt("2025-12-02 20:54:52.184", "datetime")!;
    expect(v).toMatchObject({ y: 2025, mo: 12, d: 2, h: 20, mi: 54, s: 52, frac: ".184" });
    expect(formatDt(v, "datetime")).toBe("2025-12-02 20:54:52.184");
    expect(formatDt({ ...v, d: 3 }, "datetime")).toBe("2025-12-03 20:54:52.184");
    expect(formatDt(parseDt("2025-12-02T08:00:00+08", "datetime")!, "datetime")).toBe("2025-12-02 08:00:00 +08");
    expect(formatDt(parseDt("2025-12-02", "datetime")!, "datetime")).toBe("2025-12-02 00:00:00");
  });

  it("date / time 只输出自己那一半", () => {
    expect(formatDt(parseDt("2025-12-02 20:54:52", "date")!, "date")).toBe("2025-12-02");
    expect(formatDt(parseDt("20:54:52.5", "time")!, "time")).toBe("20:54:52.5");
    expect(parseDt("9:05", "time")).toMatchObject({ h: 9, mi: 5, s: 0 });
  });

  it("不合法的认不出来", () => {
    for (const s of ["", "abc", "2025-13-01", "2025-02-30", "2025-12-02 25:00:00", "0000-00-00 00:00:00"]) expect(parseDt(s, "datetime")).toBeUndefined();
    expect(parseDt("24:00:00", "time")).toBeUndefined();
  });

  it("月历：6 行 7 列，周一在前，带出前后月的格子", () => {
    const g = monthGrid(2025, 12); // 2025-12-01 是周一
    expect(g.length).toBe(42);
    expect(g[0]).toEqual({ y: 2025, mo: 12, d: 1, inMonth: true });
    expect(g.filter(c => c.inMonth).length).toBe(31);
    const f = monthGrid(2026, 2); // 2026-02-01 是周日 → 前面补 6 天
    expect(f[6]).toEqual({ y: 2026, mo: 2, d: 1, inMonth: true });
    expect(f[0]).toMatchObject({ y: 2026, mo: 1, d: 26, inMonth: false });
  });

  it("翻月跨年", () => {
    expect(shiftMonth(2025, 12, 1)).toEqual({ y: 2026, mo: 1 });
    expect(shiftMonth(2026, 1, -1)).toEqual({ y: 2025, mo: 12 });
    expect(shiftMonth(2025, 5, 0)).toEqual({ y: 2025, mo: 5 });
  });

  it("现在", () => {
    expect(nowDt(new Date(2026, 11, 11, 15, 50, 9))).toEqual({ y: 2026, mo: 12, d: 11, h: 15, mi: 50, s: 9, frac: "", tail: "" });
  });
});