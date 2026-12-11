/**
 * SQL 编辑器的查询结果能不能直接改：只有「单表、选的都是原样字段」的 SELECT 才行。
 * 结果里的每一列都必须明确对应这张表的同名字段（没有别名、函数、JOIN、聚合），
 * 否则改了哪个格子写回哪个字段就说不清，宁可不让改。
 */

export interface EditableSource {
  /** SQL 里写在表名前面的库 / schema（schema.table）；没写就是 undefined */
  schema?: string;
  table: string;
}

const KEYWORDS = new Set(["where", "order", "limit", "offset", "fetch", "for", "group", "having", "join", "left", "right", "inner", "outer", "cross", "full", "natural", "union", "intersect", "except", "window", "on", "using", "lateral", "returning"]);

const IDENT = String.raw`(?:"[^"]+"|` + "`[^`]+`" + String.raw`|[A-Za-z_][\w$]*)`;
const unq = (s: string) => s.replace(/^["`]|["`]$/g, "");

/** 去掉注释和字符串里的内容（字符串留成 ''），这样后面按关键字判断不会被它们里面的字迷惑 */
function strip(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/--[^\n]*/g, " ")
    .replace(/'(?:[^']|'')*'/g, "''");
}

export function editableSource(sql: string): EditableSource | null {
  const s = strip(sql).trim().replace(/;\s*$/, "").trim();
  if (s.includes(";")) return null; // 多条语句
  const m = new RegExp(String.raw`^select\s+([\s\S]+?)\s+from\s+(${IDENT}(?:\.${IDENT})?)(?:\s+(?:as\s+)?(${IDENT}))?(\s[\s\S]*)?$`, "i").exec(s);
  if (!m) return null;
  let [, list, name, alias, rest = ""] = m;
  // 「别名」其实是紧跟着的关键字（where / order by …）：不是别名
  if (alias && KEYWORDS.has(alias.toLowerCase())) {
    rest = ` ${alias}${rest}`;
    alias = "";
  }
  if (/^\s*,/.test(rest)) return null; // from a, b：隐式连接
  if (/\b(join|union|intersect|except|group\s+by|having|window)\b/i.test(rest)) return null;
  if (/\bdistinct\b/i.test(list)) return null;
  if (/[()]/.test(list)) return null; // 函数 / 子查询
  const names = name.match(new RegExp(IDENT, "g")) ?? [];
  const tbl = unq(names[names.length - 1]!);
  const own = new Set([tbl.toLowerCase(), ...(alias ? [unq(alias).toLowerCase()] : [])]);
  for (const raw of list.split(",")) {
    const it = raw.trim();
    if (it === "*") continue;
    const q = new RegExp(String.raw`^(?:(${IDENT})\.)?(${IDENT}|\*)$`).exec(it);
    if (!q) return null; // 别名（as x）、表达式、字面量……
    if (q[1] && !own.has(unq(q[1]).toLowerCase())) return null; // 点的不是这张表
  }
  return { ...(names.length > 1 ? { schema: unq(names[0]!) } : {}), table: tbl };
}
