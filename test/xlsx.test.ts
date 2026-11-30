import { describe, expect, it } from "vitest";
import { colName, crc32, sheetName, toXlsx } from "../desktop/renderer/src/lib/xlsx";

/** 把 stored zip 读回来：名字 → 内容，顺便核对 CRC 和中央目录 */
function readStored(buf: Uint8Array): Map<string, string> {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const out = new Map<string, string>();
  // 末尾的「中央目录结束」
  const eocd = buf.length - 22;
  expect(dv.getUint32(eocd, true)).toBe(0x06054b50);
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  for (let i = 0; i < count; i++) {
    expect(dv.getUint32(p, true)).toBe(0x02014b50);
    const crc = dv.getUint32(p + 16, true);
    const size = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true);
    const lho = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(buf.subarray(p + 46, p + 46 + nameLen));
    expect(dv.getUint32(lho, true)).toBe(0x04034b50);
    const ln = dv.getUint16(lho + 26, true);
    const start = lho + 30 + ln;
    const data = buf.subarray(start, start + size);
    expect(crc32(data)).toBe(crc);
    out.set(name, new TextDecoder().decode(data));
    p += 46 + nameLen;
  }
  return out;
}

describe("toXlsx", () => {
  it("crc32 对得上标准值", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
  });

  it("列名：A…Z、AA", () => {
    expect([0, 25, 26, 27, 701, 702].map(colName)).toEqual(["A", "Z", "AA", "AB", "ZZ", "AAA"]);
  });

  it("工作表名去掉非法字符并限长", () => {
    expect(sheetName("a/b:c?[d]")).toBe("a_b_c__d_");
    expect(sheetName("x".repeat(40))).toHaveLength(31);
    expect(sheetName("")).toBe("Sheet1");
  });

  it("zip 结构完整，六个部件都在", () => {
    const f = readStored(toXlsx([{ name: "id" }], [[1]]));
    expect([...f.keys()].sort()).toEqual(
      ["[Content_Types].xml", "_rels/.rels", "xl/_rels/workbook.xml.rels", "xl/styles.xml", "xl/workbook.xml", "xl/worksheets/sheet1.xml"].sort(),
    );
    expect(f.get("xl/workbook.xml")).toContain('name="查询结果"');
  });

  it("表头加粗、数字是数字、空值留空、长数字串和日期保持文字", () => {
    const rows = [
      [1, "张三", null, true, "9007199254740993", "2026-01-02 03:04:05"],
      [2.5, "a & <b> \"c\"", undefined, false, "007", { k: [1, 2] }],
    ];
    const cols = ["id", "名字", "空", "ok", "big", "ts"].map(name => ({ name }));
    const x = readStored(toXlsx(cols, rows)).get("xl/worksheets/sheet1.xml")!;
    expect(x).toContain('<c r="A1" s="1" t="inlineStr"><is><t>id</t></is></c>');
    expect(x).toContain('<c r="A2"><v>1</v></c>');
    expect(x).toContain('<c r="A3"><v>2.5</v></c>');
    expect(x).toContain("<t>张三</t>");
    expect(x).not.toContain('r="C2"');
    expect(x).not.toContain('r="C3"');
    expect(x).toContain('<c r="D2" t="b"><v>1</v></c>');
    expect(x).toContain('<c r="D3" t="b"><v>0</v></c>');
    expect(x).toContain('<c r="E2" t="inlineStr"><is><t>9007199254740993</t></is></c>');
    expect(x).toContain("<t>007</t>");
    expect(x).toContain("a &amp; &lt;b&gt; &quot;c&quot;");
    expect(x).toContain("{&quot;k&quot;:[1,2]}");
    expect(x).toContain('<pane ySplit="1"');
  });

  it("控制字符去掉、前后空白保留、超长单元格截断", () => {
    const x = readStored(toXlsx([{ name: "v" }], [["a\u0000b\u0007c"], [" x "], ["y".repeat(40000)]])).get("xl/worksheets/sheet1.xml")!;
    expect(x).toContain("<t>abc</t>");
    expect(x).toContain('<t xml:space="preserve"> x </t>');
    const long = /<t>(y+…)<\/t>/.exec(x)!;
    expect(long[1].length).toBe(32767);
  });

  it("没有数据也能生成（只有表头）", () => {
    const f = readStored(toXlsx([{ name: "a" }, { name: "b" }], []));
    expect(f.get("xl/worksheets/sheet1.xml")).toContain('<row r="1">');
  });

  it("同样的输入得到同样的字节", () => {
    const a = toXlsx([{ name: "a" }], [[1], ["x"]]);
    const b = toXlsx([{ name: "a" }], [[1], ["x"]]);
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
  });
});
