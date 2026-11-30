/**
 * 查询结果导出成 Excel（.xlsx）。不依赖任何库：xlsx 就是一个 zip，里面放几个 XML，
 * 这里手写一个「不压缩」的 zip（Excel / WPS / Numbers 都能直接打开）。
 * 纯函数，不碰 DOM。
 */

export interface XlsxColumn {
  name: string;
}

const enc = new TextEncoder();

// ───────── zip（只存不压）─────────

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(b: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function zipStored(files: Array<{ name: string; data: Uint8Array }>): Uint8Array {
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  const u16 = (v: number) => [v & 0xff, (v >>> 8) & 0xff];
  const u32 = (v: number) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
  for (const f of files) {
    const name = enc.encode(f.name);
    const crc = crc32(f.data);
    const size = f.data.length;
    // 通用标志位 bit 11 = 文件名是 UTF-8；时间固定成 1980-01-01，让同样的内容得到同样的文件
    const local = new Uint8Array([0x50, 0x4b, 0x03, 0x04, ...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x21), ...u32(crc), ...u32(size), ...u32(size), ...u16(name.length), ...u16(0)]);
    parts.push(local, name, f.data);
    central.push(
      new Uint8Array([0x50, 0x4b, 0x01, 0x02, ...u16(20), ...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x21), ...u32(crc), ...u32(size), ...u32(size), ...u16(name.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(offset)]),
      name,
    );
    offset += local.length + name.length + size;
  }
  const cdSize = central.reduce((n, p) => n + p.length, 0);
  const end = new Uint8Array([0x50, 0x4b, 0x05, 0x06, ...u16(0), ...u16(0), ...u16(files.length), ...u16(files.length), ...u32(cdSize), ...u32(offset), ...u16(0)]);
  const all = [...parts, ...central, end];
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of all) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

// ───────── 工作表 ─────────

/** Excel 单元格最多 32767 个字符，行最多 1048576 */
const MAX_CELL = 32767;
export const MAX_ROWS = 1_048_575;

/** XML 里不允许的控制字符去掉，再转义 */
const esc = (s: string): string =>
  s
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/** 第 n 列（从 0 起）的列名：A、B、…、Z、AA */
export function colName(n: number): string {
  let s = "";
  for (let x = n + 1; x > 0; x = Math.floor((x - 1) / 26)) s = String.fromCharCode(65 + ((x - 1) % 26)) + s;
  return s;
}

const text = (v: unknown): string => {
  if (typeof v === "string") return v;
  if (typeof v === "object") return JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x));
  return String(v);
};

/** 一个单元格：数字写成数字，布尔写成布尔，其余（日期、长数字串、JSON……）都写成文字，原样不丢精度 */
function cell(ref: string, v: unknown, style = 0): string {
  const s = style ? ` s="${style}"` : "";
  if (v === null || v === undefined) return "";
  if (typeof v === "number" && Number.isFinite(v)) return `<c r="${ref}"${s}><v>${v}</v></c>`;
  if (typeof v === "boolean") return `<c r="${ref}"${s} t="b"><v>${v ? 1 : 0}</v></c>`;
  let t = text(v);
  if (t.length > MAX_CELL) t = t.slice(0, MAX_CELL - 1) + "…";
  const sp = /^\s|\s$|\n/.test(t) ? ` xml:space="preserve"` : "";
  return `<c r="${ref}"${s} t="inlineStr"><is><t${sp}>${esc(t)}</t></is></c>`;
}

/** 列宽：按表头和前 200 行里最长的内容估（中文算两格），限制在 8~60 */
function widths(columns: XlsxColumn[], rows: unknown[][]): number[] {
  const w = columns.map(c => cw(c.name));
  for (let r = 0; r < Math.min(rows.length, 200); r++) {
    for (let i = 0; i < columns.length; i++) {
      const v = rows[r]?.[i];
      if (v === null || v === undefined) continue;
      const t = text(v);
      w[i] = Math.max(w[i], cw(t.length > 80 ? t.slice(0, 80) : t));
    }
  }
  return w.map(x => Math.min(60, Math.max(8, x + 2)));
}

const cw = (s: string): number => {
  let n = 0;
  for (const ch of s) n += ch.charCodeAt(0) > 0xff ? 2 : 1;
  return n;
};

/** 工作表名：Excel 不许有 \ / ? * [ ] : 且最长 31 */
export const sheetName = (s: string): string => s.replace(/[\\/?*[\]:]/g, "_").slice(0, 31) || "Sheet1";

const XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n`;

export function toXlsx(columns: XlsxColumn[], rows: unknown[][], sheet = "查询结果"): Uint8Array {
  const body = rows.slice(0, MAX_ROWS);
  const head = `<row r="1">${columns.map((c, i) => cell(`${colName(i)}1`, c.name, 1)).join("")}</row>`;
  const data = body
    .map((r, ri) => {
      const n = ri + 2;
      return `<row r="${n}">${columns.map((_c, i) => cell(`${colName(i)}${n}`, r[i])).join("")}</row>`;
    })
    .join("");
  const cols = widths(columns, body)
    .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
    .join("");
  const sheetXml =
    XML +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` +
    (columns.length ? `<cols>${cols}</cols>` : "") +
    `<sheetData>${head}${data}</sheetData></worksheet>`;
  const files: Array<[string, string]> = [
    [
      "[Content_Types].xml",
      XML +
        `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>` +
        `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
        `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
        `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
    ],
    ["_rels/.rels", XML + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    [
      "xl/workbook.xml",
      XML + `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${esc(sheetName(sheet))}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    ],
    [
      "xl/_rels/workbook.xml.rels",
      XML +
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>` +
        `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    ],
    [
      "xl/styles.xml",
      XML +
        `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>` +
        `<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFF2F2F2"/><bgColor indexed="64"/></patternFill></fill></fills>` +
        `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
        `<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/></cellXfs></styleSheet>`,
    ],
    ["xl/worksheets/sheet1.xml", sheetXml],
  ];
  return zipStored(files.map(([name, s]) => ({ name, data: enc.encode(s) })));
}

export const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
