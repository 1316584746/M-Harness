import { describe, expect, it } from "vitest";
import { editableSource } from "../desktop/renderer/src/lib/queryEdit";

describe("editableSource：哪些查询结果可以直接改值", () => {
  it("单表、选的都是原样字段：可以（截图里那种 schema.table + WHERE）", () => {
    expect(editableSource("SELECT\n  uuid,\n  rule_name,\n  claim_times\nFROM public.equity_rule\nWHERE claim_times IS NULL")).toEqual({ schema: "public", table: "equity_rule" });
    expect(editableSource("select * from t;")).toEqual({ table: "t" });
    expect(editableSource("SELECT a.id, a.name FROM `shop` a WHERE a.id > 1 ORDER BY a.id LIMIT 10")).toEqual({ table: "shop" });
    expect(editableSource('select "Id", "Name" from "Users" as u where u.x = 1')).toEqual({ table: "Users" });
  });
  it("末尾分号、前面的注释都不影响", () => {
    expect(editableSource("-- 查一下\nSELECT id FROM t WHERE name = 'a;b' ;")).toEqual({ table: "t" });
  });
  it("别名、函数、表达式：不行（改了写回哪个字段说不清）", () => {
    expect(editableSource("SELECT id AS x FROM t")).toBeNull();
    expect(editableSource("SELECT count(*) FROM t")).toBeNull();
    expect(editableSource("SELECT id + 1 FROM t")).toBeNull();
    expect(editableSource("SELECT 1 FROM t")).toBeNull();
    expect(editableSource("SELECT DISTINCT id FROM t")).toBeNull();
  });
  it("JOIN / UNION / 分组 / 多表 / 子查询 / 多条语句：不行", () => {
    expect(editableSource("SELECT a.id FROM a JOIN b ON a.id = b.id")).toBeNull();
    expect(editableSource("SELECT id FROM a, b")).toBeNull();
    expect(editableSource("SELECT id FROM a UNION SELECT id FROM b")).toBeNull();
    expect(editableSource("SELECT id FROM a GROUP BY id")).toBeNull();
    expect(editableSource("SELECT id FROM (SELECT id FROM a) x")).toBeNull();
    expect(editableSource("SELECT id FROM a; SELECT id FROM b")).toBeNull();
  });
  it("点的是别的表：不行；不是 SELECT：不行", () => {
    expect(editableSource("SELECT b.id FROM a")).toBeNull();
    expect(editableSource("UPDATE t SET a = 1")).toBeNull();
    expect(editableSource("EXPLAIN SELECT id FROM t")).toBeNull();
    expect(editableSource("WITH x AS (SELECT 1) SELECT * FROM x")).toBeNull();
  });
});
