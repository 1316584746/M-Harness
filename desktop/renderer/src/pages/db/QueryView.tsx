import { useEffect, useMemo, useRef, useState } from "react";
import { isWritableEnv, type DbDialect, type DbQueryResult, type DbRowOp, type DbStructure, type DbTableRef } from "../../../../shared/db";
import type { Connection } from "../../../../shared/connections";
import { api } from "../../api";
import { Icon } from "../../components/Icon";
import { download } from "../../lib/download";
import { toXlsx, XLSX_MIME } from "../../lib/xlsx";
import { saveQuery, type SavedQuery } from "../../lib/savedQueries";
import { cellText, formatSql, isLossy, isNull, isReadSql, splitStatements, statementsCovering, toCsv, toggleComment, toJson } from "../../lib/sqlText";
import { editableSource } from "../../lib/queryEdit";
import { DataGrid } from "./DataGrid";
import { SqlEditor, type SqlEditorHandle } from "./SqlEditor";
import { useCompletionSource } from "./useCompletionSource";

export interface QueryInit {
  connId: string;
  database?: string;
  schema?: string;
  sql: string;
  /** 打开后马上运行一次 */
  autoRun?: boolean;
  /** 从「查询」里保存的某条打开的：再点保存就是更新它 */
  savedId?: string;
  name?: string;
}

/** SQL 编辑器标签：写 SQL、Ctrl+Enter 运行光标所在的完整语句（有选中则扩到覆盖的完整语句），结果在下面的表格里 */
export function QueryView({ conns, init, active, onSaved }: { conns: Connection[]; init: QueryInit; active: boolean; onSaved: (q: SavedQuery) => void }) {
  const [savedId, setSavedId] = useState(init.savedId);
  const [name, setName] = useState(init.name ?? "");
  const [naming, setNaming] = useState(false);
  const [flash, setFlash] = useState("");
  const [connId, setConnId] = useState(init.connId);
  const conn = conns.find(c => c.id === connId) ?? conns[0];
  const dialect = conn?.fields.dbType as DbDialect | undefined;
  const writable = !!conn && isWritableEnv(conn.env);
  const [database, setDatabase] = useState(init.database ?? "");
  const [schema, setSchema] = useState(init.schema ?? (dialect === "postgresql" ? "public" : ""));
  const [dbs, setDbs] = useState<string[]>([]);
  const [schemas, setSchemas] = useState<string[]>([]);
  const [sql, setSql] = useState(init.sql);
  const caret = useRef({ a: 0, b: 0 });
  /** 编辑器里有没有选中文字：有就在工具栏冒出一个带文字的「运行选中」 */
  const [hasSel, setHasSel] = useState(false);
  const editor = useRef<SqlEditorHandle>(null);
  const [res, setRes] = useState<DbQueryResult | null>(null);
  const [err, setErr] = useState("");
  const [running, setRunning] = useState(false);
  const [editorH, setEditorH] = useState(240);
  const [gen, setGen] = useState(0);
  const [ran, setRan] = useState("");
  /** 结果对应的、真正执行的那条语句（判断结果能不能直接改用） */
  const [execSql, setExecSql] = useState("");
  const [st, setSt] = useState<DbStructure | null>(null);
  const [changes, setChanges] = useState<Map<number, Record<string, string | null>>>(new Map());
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const dbName = database || conn?.fields.database || "";

  // 换了连接：重新取库列表，库名回到连接里配的默认库
  useEffect(() => {
    if (!conn) return;
    let live = true;
    void api.dbDatabases(conn.id).then(r => live && setDbs(r.ok ? r.data : []));
    return () => {
      live = false;
    };
  }, [conn?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!conn || dialect !== "postgresql") return setSchemas([]);
    let live = true;
    void api.dbSchemas({ connectionId: conn.id, database: dbName || undefined }).then(r => live && setSchemas(r.ok ? r.data.map(s => s.name) : []));
    return () => {
      live = false;
    };
  }, [conn?.id, dbName, dialect]); // eslint-disable-line react-hooks/exhaustive-deps

  const completion = useCompletionSource(conn, dbName, schema, schemas);

  const dbOptions = useMemo(() => (dbName && !dbs.includes(dbName) ? [dbName, ...dbs] : dbs), [dbs, dbName]);

  const scope = () => ({ connectionId: conn!.id, database: dbName || undefined, schema: dialect === "postgresql" && schema ? schema : undefined, maxRows: 1000 });

  /** 光标 / 选区覆盖到的完整语句（半截选中也会扩成整条） */
  const covering = () => {
    const [a, b] = editor.current?.selection() ?? [caret.current.a, caret.current.b];
    return statementsCovering(sql, a, b).map(s => s.text.trim()).filter(Boolean);
  };

  /** 运行一条语句（行首的按钮、Ctrl+Enter 都走这里） */
  const runText = async (text: string, shown = text) => {
    if (!conn || running) return;
    if (!text) return setErr("没有可运行的语句");
    if (!isReadSql(text) && !window.confirm(`要在「${conn.name}」（${conn.env}）里执行这条语句吗？\n\n${text.slice(0, 300)}`)) return;
    setRunning(true);
    setErr("");
    setMsg(null);
    const r = await api.dbQuery({ ...scope(), sql: text });
    setRunning(false);
    setRan(shown);
    if (r.ok) {
      setExecSql(text);
      setRes(r.data);
      setGen(g => g + 1);
    } else {
      setRes(null);
      setErr(r.error);
    }
  };
  /** Ctrl+Enter / 运行选中：扩到完整语句；盖住多条就依次跑 */
  const run = () => {
    const list = covering();
    if (!list.length) return setErr("没有可运行的语句");
    if (list.length === 1) return void runText(list[0]);
    return void runList(list);
  };

  /** 依次跑多条，出错就停；表格里显示最后一条的结果 */
  const runList = async (list: string[]) => {
    if (!conn || running) return;
    if (!list.length) return setErr("没有可运行的语句");
    if (list.some(s => !isReadSql(s)) && !window.confirm(`要在「${conn.name}」（${conn.env}）里依次执行这 ${list.length} 条语句吗？其中有会修改数据的语句。\n\n${list.map(s => s.replace(/\s+/g, " ").slice(0, 80)).slice(0, 8).join("\n")}${list.length > 8 ? "\n…" : ""}`)) return;
    setRunning(true);
    setErr("");
    setMsg(null);
    let last: DbQueryResult | null = null;
    for (let i = 0; i < list.length; i++) {
      const r = await api.dbQuery({ ...scope(), sql: list[i] });
      if (!r.ok) {
        setRunning(false);
        setRes(null);
        setRan(list[i]);
        return setErr(`第 ${i + 1} 条语句出错（前面 ${i} 条已执行）：${r.error}`);
      }
      last = r.data;
    }
    setRunning(false);
    setExecSql(list[list.length - 1]);
    setRes(last);
    setRan(`共执行 ${list.length} 条语句，这是最后一条的结果`);
    setGen(g => g + 1);
  };

  /** 依次运行编辑器里的全部语句 */
  const runAll = () => void runList(splitStatements(sql).map(s => s.text.trim()).filter(Boolean));

  // 从 AI 助手带过来的：打开就运行一次（一条就运行它，多条依次运行；会改数据的语句照样先确认）
  const autoRan = useRef(false);
  useEffect(() => {
    if (!init.autoRun || autoRan.current || !conn) return;
    autoRan.current = true;
    const n = splitStatements(init.sql).length;
    void (n > 1 ? runAll() : runText(init.sql.trim()));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conn?.id]);

  /** 看执行计划：在语句前加 EXPLAIN（不会真的执行它）；多条时只看第一条 */
  const explain = () => {
    const text = (covering()[0] ?? "").replace(/;\s*$/, "");
    if (!text) return setErr("没有可运行的语句");
    return runText(/^\s*explain\b/i.test(text) ? text : `EXPLAIN ${text}`, text);
  };

  const format = () => {
    const [a, b] = editor.current?.selection() ?? [0, 0];
    const part = b > a;
    const out = formatSql(part ? sql.slice(a, b) : sql);
    const next = part ? sql.slice(0, a) + out + sql.slice(b) : out;
    if (next === sql) return;
    editor.current?.replace(next, part ? a : 0, part ? a + out.length : 0);
  };

  const comment = () => {
    const [a, b] = editor.current?.selection() ?? [0, 0];
    const r = toggleComment(sql, a, b);
    editor.current?.replace(r.value, r.a, r.b);
  };

  const doSave = (nm: string) => {
    if (!conn) return;
    const q = saveQuery({ id: savedId, connId: conn.id, name: nm.trim() || "未命名查询", sql, database: dbName || undefined, schema: dialect === "postgresql" && schema ? schema : undefined });
    setSavedId(q.id);
    setName(q.name);
    setNaming(false);
    setFlash("已保存");
    setTimeout(() => setFlash(""), 2000);
    onSaved(q);
  };

  /** Ctrl+S（Mac 是 Cmd+S）保存查询：已经保存过的直接更新，第一次保存弹出起名；编辑器、输入框里按都行 */
  const onSaveKey = (e: React.KeyboardEvent) => {
    if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== "s") return;
    e.preventDefault();
    if (!sql.trim()) return;
    if (naming || savedId) doSave(name);
    else setNaming(true);
  };

  const splitDrag = (e: React.PointerEvent) => {
    e.preventDefault();
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const y0 = e.clientY;
    const h0 = editorH;
    const move = (ev: PointerEvent) => setEditorH(Math.max(90, Math.min(700, Math.round(h0 + ev.clientY - y0))));
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
  };

  // ───── 结果里直接改值：单表、选的都是原样字段的 SELECT，改完点「提交」写回 ─────
  const source = useMemo(() => (writable && res?.columns.length ? editableSource(execSql) : null), [writable, res, execSql]);
  const tableRef: DbTableRef | null = useMemo(() => {
    if (!conn || !source) return null;
    const pg = dialect === "postgresql";
    return { connectionId: conn.id, database: pg ? dbName || undefined : source.schema || dbName || undefined, schema: pg ? source.schema || schema || undefined : undefined, table: source.table };
  }, [conn?.id, source, dialect, dbName, schema]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    setChanges(new Map());
    setSt(null);
    if (!tableRef) return;
    let live = true;
    void api.dbStructure(tableRef).then(r => live && setSt(r.ok ? r.data : null));
    return () => {
      live = false;
    };
  }, [res, tableRef]); // eslint-disable-line react-hooks/exhaustive-deps
  const resCols = res?.columns ?? [];
  const pkCols = (st?.columns ?? []).filter(c => c.pk).map(c => c.name);
  const hasPk = pkCols.length > 0 && pkCols.every(p => resCols.some(c => c.name === p));
  const canWrite = !!tableRef && !!st && !st.view;
  const canEdit = (r: number, c: number) => canWrite && hasPk && !!st!.columns.some(x => x.name === resCols[c]?.name) && !isLossy(res!.rows[r]?.[c]);
  const onEdit = (r: number, c: number, value: string | null) => {
    const name = resCols[c].name;
    const orig = res!.rows[r][c];
    const same = isNull(orig) ? value === null : value === cellText(orig);
    setChanges(m => {
      const next = new Map(m);
      const row = { ...(next.get(r) ?? {}) };
      if (same) delete row[name];
      else row[name] = value;
      if (Object.keys(row).length) next.set(r, row);
      else next.delete(r);
      return next;
    });
  };
  const pending = [...changes.values()].reduce((a, c) => a + Object.keys(c).length, 0);
  const commit = async () => {
    if (!res || !tableRef || !pending) return;
    const ops: DbRowOp[] = [...changes].map(([i, values]) => ({ kind: "update", key: Object.fromEntries(pkCols.map(p => [p, res.rows[i][resCols.findIndex(c => c.name === p)]])), values }));
    setSaving(true);
    setMsg(null);
    const r = await api.dbApply({ ...tableRef, ops });
    setSaving(false);
    if (!r.ok) return setMsg({ ok: false, text: `提交失败，所有修改都没有生效：${r.error}` });
    const n = pending;
    await runText(execSql, ran);
    setMsg({ ok: true, text: `已提交 ${n} 处修改，结果已刷新` });
  };
  const gridRows = useMemo(
    () =>
      (res?.rows ?? []).map((cells, i) => {
        const ch = changes.get(i);
        return ch ? { cells: cells.map((v, ci) => (resCols[ci].name in ch ? ch[resCols[ci].name] : v)), changed: resCols.map(c => c.name in ch) } : { cells };
      }),
    [res, changes], // eslint-disable-line react-hooks/exhaustive-deps
  );

  if (!conn) return <div className="dg-empty" hidden={!active}>没有数据库连接</div>;

  return (
    <div className="qv" data-testid="db-query-view" hidden={!active} onKeyDown={onSaveKey}>
      <div className="qv-bar">
        <button className="qv-ib run" data-testid="qv-run" disabled={running} onClick={() => void run()} data-tip="运行光标所在的完整语句；有选中则扩成覆盖的完整语句（Ctrl + Enter）" aria-label="运行">
          <Icon name="play" size={14} />
        </button>
        <button className="qv-ib run" data-testid="qv-run-all" disabled={running} onClick={() => void runAll()} data-tip="依次运行全部语句，出错就停（Ctrl + Shift + Enter）" aria-label="运行全部">
          <Icon name="playAll" size={15} />
        </button>
        {hasSel && (
          // 按下时不抢走输入框的焦点和选区
          <button className="btn sm qv-run-sel" data-testid="qv-run-sel" disabled={running} onMouseDown={e => e.preventDefault()} onClick={() => void run()} title="运行选中范围覆盖的完整语句（Ctrl + Enter）">
            <Icon name="play" size={12} /> 运行选中
          </button>
        )}
        <button className="qv-ib" data-testid="qv-explain" disabled={running} onClick={() => void explain()} data-tip="查看执行计划（EXPLAIN，不会真的执行）" aria-label="执行计划">
          <Icon name="branch" size={15} />
        </button>
        <span className="qv-sep" />
        <button className="qv-ib" data-testid="qv-format" disabled={!sql.trim()} onClick={format} data-tip="格式化 SQL（有选中的就只格式化选中的部分）" aria-label="格式化">
          <Icon name="format" size={15} />
        </button>
        <button className="qv-ib" data-testid="qv-comment" onClick={comment} data-tip="注释 / 取消注释选中的行（Ctrl + /）" aria-label="注释">
          <Icon name="comment" size={15} />
        </button>
        <span className="qv-sep" />
        {naming ? (
          <span className="qv-name">
            <input
              autoFocus
              data-testid="qv-name"
              value={name}
              placeholder="给这个查询起个名字"
              spellCheck={false}
              onChange={e => setName(e.target.value)}
              onKeyDown={e => {
                if (e.key === "Enter") doSave(name);
                else if (e.key === "Escape") setNaming(false);
              }}
            />
            <button className="btn sm primary" data-testid="qv-name-ok" onClick={() => doSave(name)}>
              保存
            </button>
            <button className="btn sm" onClick={() => setNaming(false)}>
              取消
            </button>
          </span>
        ) : (
          <button className="qv-ib" data-testid="qv-save" disabled={!sql.trim()} data-tip={savedId ? `更新已保存的查询「${name}」（Ctrl + S）` : "保存到左边「查询」里（Ctrl + S）"} aria-label="保存" onClick={() => (savedId ? doSave(name) : setNaming(true))}>
            <Icon name="save" size={15} />
          </button>
        )}
        {flash && <span className="qv-flash">{flash}</span>}
        <span className="spacer" />
        <select
          data-testid="qv-conn"
          value={conn.id}
          onChange={e => {
            const c = conns.find(x => x.id === e.target.value);
            setConnId(e.target.value);
            setDatabase("");
            setSchema(c?.fields.dbType === "postgresql" ? "public" : "");
          }}
        >
          {conns.map(c => (
            <option key={c.id} value={c.id}>
              {c.name}（{c.env}）
            </option>
          ))}
        </select>
        <select data-testid="qv-db" value={dbName} onChange={e => setDatabase(e.target.value)} title="库">
          {dbName === "" && <option value="">（默认库）</option>}
          {dbOptions.map(d => (
            <option key={d} value={d}>
              {d}
            </option>
          ))}
        </select>
        {dialect === "postgresql" && (
          <select value={schema} onChange={e => setSchema(e.target.value)} title="schema（相当于 search_path）">
            {[...new Set([schema || "public", ...schemas])].map(s => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        )}
        <span className={`db-rw ${writable ? "rw" : "ro"}`} title={writable ? "开发 / 测试环境：可以执行写语句（INSERT / UPDATE / DELETE / DDL）" : `环境是「${conn.env}」，只读，只能查询`}>
          {writable ? "可读写" : "只读"}
        </span>
      </div>
      <div className="qv-editor" style={{ height: editorH }}>
        <SqlEditor
          ref={editor}
          testid="qv-editor"
          value={sql}
          onChange={setSql}
          onRun={() => void run()}
          onRunStatement={t => void runText(t)}
          onRunAll={() => void runAll()}
          onCaret={(a, b) => {
            caret.current = { a, b };
            setHasSel(sql.slice(a, b).trim() !== "");
          }}
          completion={completion}
          placeholder="写 SQL，Ctrl + Enter 运行完整语句；点行号可选中整条再复制；输入时有表名、字段提示，Ctrl + 空格手动唤起"
        />
      </div>
      <div className="qv-split" onPointerDown={splitDrag} title="拖动调整高度" />
      <div className="qv-res">
        {err ? (
          <div className="tv-err" data-testid="qv-err">
            {err}
          </div>
        ) : res ? (
          res.columns.length ? (
            <>
              {pending > 0 && (
                <div className="tv-pending" data-testid="qv-pending">
                  <span>
                    有 <b>{pending}</b> 处修改还没提交
                  </span>
                  <span className="spacer" />
                  <button className="btn sm" disabled={saving} onClick={() => setChanges(new Map())}>
                    <Icon name="undo" size={13} /> 撤销
                  </button>
                  <button className="btn sm primary" data-testid="qv-commit" disabled={saving} onClick={() => void commit()}>
                    <Icon name="check" size={13} /> {saving ? "提交中…" : "提交"}
                  </button>
                </div>
              )}
              {msg && <div className={`tv-msg ${msg.ok ? "ok" : "bad"}`}>{msg.text}</div>}
              {tableRef && st && !st.view && !hasPk && <div className="tv-msg warn">{pkCols.length ? `结果里没有主键列（${pkCols.join("、")}），没法定位到某一行，所以不能改；把主键列加进 SELECT 就可以了。` : "这张表没有主键，没法定位到某一行，所以不能在这里改。"}</div>}
              <DataGrid testid="qv-grid" columns={res.columns.map(c => ({ name: c.name, type: c.dataType, pk: pkCols.includes(c.name) || undefined }))} rows={gridRows} canEdit={canEdit} onEdit={onEdit} resetKey={gen} empty="查询没有返回数据" />
            </>
          ) : (
            <div className="qv-ok" data-testid="qv-ok">
              <Icon name="check" size={16} /> 执行成功{res.affectedRows !== undefined ? `，影响 ${res.affectedRows} 行` : ""}
            </div>
          )
        ) : (
          <div className="dg-empty">{running ? "运行中…" : "运行后结果显示在这里"}</div>
        )}
        {res && (
          <div className="tv-foot">
            <span data-testid="qv-count">{res.columns.length ? `${res.rowCount} 行${res.truncated ? "（只取了前 1000 行）" : ""}` : "无结果集"}</span>
            <span className="dim">{res.elapsedMs} ms</span>
            <span className="dim mono qv-ran" title={ran}>
              {ran.replace(/\s+/g, " ").slice(0, 80)}
            </span>
            {canWrite && hasPk && <span className="dim" data-testid="qv-editable">双击格子可以改值，改完点「提交」</span>}
            <span className="spacer" />
            {res.columns.length > 0 && (
              <>
                <button className="btn sm" data-testid="qv-export-xlsx" title="导出成 Excel（.xlsx）" onClick={() => download("query.xlsx", toXlsx(res.columns, res.rows), XLSX_MIME)}>
                  <Icon name="download" size={13} /> Excel
                </button>
                <button className="btn sm" onClick={() => download("query.csv", toCsv(res.columns, res.rows), "text/csv")}>
                  <Icon name="download" size={13} /> CSV
                </button>
                <button className="btn sm" onClick={() => download("query.json", toJson(res.columns, res.rows), "application/json")}>
                  <Icon name="download" size={13} /> JSON
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
