import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Connection } from "../../../shared/connections";
import { fmtSlsTime, type SlsLog, type SlsQueryResult } from "../../../shared/sls";
import { api } from "../api";
import { Icon } from "../components/Icon";

const RANGES: Array<{ id: string; label: string; ms: number }> = [
  { id: "15m", label: "最近 15 分钟", ms: 15 * 60_000 },
  { id: "1h", label: "最近 1 小时", ms: 3_600_000 },
  { id: "6h", label: "最近 6 小时", ms: 6 * 3_600_000 },
  { id: "8h", label: "最近 8 小时", ms: 8 * 3_600_000 },
  { id: "24h", label: "最近 24 小时", ms: 24 * 3_600_000 },
  { id: "7d", label: "最近 7 天", ms: 7 * 24 * 3_600_000 },
];
const PAGE = 100;
const SEL_KEY = "mh.logs.sel";
const HIST_KEY = "mh.logs.history";

interface Sel {
  connId: string;
  project: string;
  logstore: string;
  range: string;
  query: string;
}

const loadSel = (): Partial<Sel> => {
  try {
    return JSON.parse(localStorage.getItem(SEL_KEY) ?? "{}");
  } catch {
    return {};
  }
};
const loadHist = (): string[] => {
  try {
    const h = JSON.parse(localStorage.getItem(HIST_KEY) ?? "[]");
    return Array.isArray(h) ? h.filter((x: unknown) => typeof x === "string").slice(0, 20) : [];
  } catch {
    return [];
  }
};

/** datetime-local 的值 ←→ 毫秒 */
const toLocalInput = (ms: number) => {
  const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60_000);
  return d.toISOString().slice(0, 16);
};

const levelOf = (l: SlsLog) => (l.level ?? l.Level ?? l.severity ?? "").toUpperCase();
const textOf = (l: SlsLog) => l.message ?? l.content ?? l.msg ?? l.log ?? "";
const visible = (l: SlsLog) => Object.entries(l).filter(([k]) => !k.startsWith("__tag__:") && k !== "__source__" && k !== "__topic__" && k !== "__time_ns_part__");

/**
 * 日志：查阿里云日志服务（SLS）。只读；AccessKey 留在主进程，这里只发「查哪个库、什么语句、什么时间」。
 */
export function Logs({ active, onManage }: { active: boolean; onManage: () => void }) {
  const [conns, setConns] = useState<Connection[] | null>(null);
  const saved = useRef(loadSel()).current;
  const [connId, setConnId] = useState(saved.connId ?? "");
  const [projects, setProjects] = useState<string[]>([]);
  const [project, setProject] = useState(saved.project ?? "");
  const [stores, setStores] = useState<string[]>([]);
  const [storeErr, setStoreErr] = useState("");
  const [logstore, setLogstore] = useState(saved.logstore ?? "");
  const [range, setRange] = useState(saved.range ?? "8h");
  const [from, setFrom] = useState(() => toLocalInput(Date.now() - 3_600_000));
  const [to, setTo] = useState(() => toLocalInput(Date.now()));
  const [query, setQuery] = useState(saved.query ?? "");
  const [reverse, setReverse] = useState(true);
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<(SlsQueryResult & { logs: SlsLog[] }) | null>(null);
  const [logs, setLogs] = useState<SlsLog[]>([]);
  const [open, setOpen] = useState<Set<number>>(new Set());
  const [hist, setHist] = useState<string[]>(loadHist);
  const lastWin = useRef<{ from: number; to: number }>({ from: 0, to: 0 });
  const seq = useRef(0);

  const load = useCallback(() => {
    void api.connectionList().then(l => setConns(l.filter(c => c.kind === "sls" && c.enabled)));
  }, []);
  useEffect(() => {
    load();
    return api.onConnectionsChanged(load);
  }, [load]);

  const conn = conns?.find(c => c.id === connId);
  // 连接没选或已被删：选第一个
  useEffect(() => {
    if (!conns) return;
    if (!conns.some(c => c.id === connId)) setConnId(conns[0]?.id ?? "");
  }, [conns, connId]);

  // 换连接：取项目列表（连接里固定了项目就只有它一个；没固定就是账号下的全部项目）
  useEffect(() => {
    if (!conn) return setProjects([]);
    let live = true;
    setStoreErr("");
    const fixed = (conn.fields.project ?? "").trim();
    if (fixed) {
      setProjects([fixed]);
      setProject(fixed);
      return;
    }
    setProjects([]);
    void api.slsProjects(conn.id).then(r => {
      if (!live) return;
      setProjects(r.projects);
      setStoreErr(r.ok ? "" : (r.error ?? "取项目列表失败"));
      setProject(cur => (cur && r.projects.includes(cur) ? cur : (r.projects[0] ?? "")));
    });
    return () => {
      live = false;
    };
  }, [conn?.id, conn?.fields.project]); // eslint-disable-line react-hooks/exhaustive-deps

  // 换项目：取日志库列表，默认选连接里设的
  useEffect(() => {
    if (!conn || !project) return setStores([]);
    let live = true;
    const fixed = !!(conn.fields.project ?? "").trim();
    void api.slsLogstores(conn.id, project).then(r => {
      if (!live) return;
      setStores(r.logstores);
      setStoreErr(r.ok ? "" : (r.error ?? "取日志库失败"));
      const dflt = fixed ? conn.fields.logstore : "";
      setLogstore(cur => (cur && r.logstores.includes(cur) ? cur : dflt && (r.logstores.includes(dflt) || !r.ok) ? dflt : (r.logstores[0] ?? "")));
    });
    return () => {
      live = false;
    };
  }, [conn?.id, project]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    localStorage.setItem(SEL_KEY, JSON.stringify({ connId, project, logstore, range, query }));
  }, [connId, project, logstore, range, query]);

  const window_ = (): { from: number; to: number } | string => {
    if (range === "custom") {
      const f = new Date(from).getTime();
      const t = new Date(to).getTime();
      if (!Number.isFinite(f) || !Number.isFinite(t)) return "请填写开始和结束时间";
      if (t <= f) return "结束时间要晚于开始时间";
      return { from: f, to: t };
    }
    const now = Date.now();
    return { from: now - (RANGES.find(r => r.id === range)?.ms ?? 900_000), to: now };
  };

  /** more=true：接着上一次的时间窗口往后翻页 */
  const run = async (more = false) => {
    if (!conn || !project || !logstore || busy) return;
    const w = more ? lastWin.current : window_();
    if (typeof w === "string") return setRes({ ok: false, error: w, logs: [], analytic: false, progress: "", elapsedMs: 0 });
    const my = ++seq.current;
    setBusy(true);
    const offset = more ? logs.length : 0;
    const r = await api.slsQuery({ connId: conn.id, project, logstore, query: query.trim() || "*", from: w.from, to: w.to, line: PAGE, offset, reverse });
    if (my !== seq.current) return;
    setBusy(false);
    lastWin.current = w;
    if (more && r.ok) {
      setLogs(l => [...l, ...r.logs]);
      setRes({ ...r, logs: [] });
    } else {
      setLogs(r.logs);
      setOpen(new Set());
      setRes({ ...r, logs: [] });
    }
    const q = query.trim();
    if (!more && r.ok && q) {
      const h = [q, ...hist.filter(x => x !== q)].slice(0, 20);
      setHist(h);
      localStorage.setItem(HIST_KEY, JSON.stringify(h));
    }
  };

  const toggle = (i: number) =>
    setOpen(s => {
      const n = new Set(s);
      if (n.has(i)) n.delete(i);
      else n.add(i);
      return n;
    });

  const cols = useMemo(() => (res?.analytic ? [...new Set(logs.flatMap(l => Object.keys(l)))].filter(k => k !== "__source__" && k !== "__time__") : []), [res?.analytic, logs]);

  if (conns && conns.length === 0)
    return (
      <div className="page" data-testid="logs-page" hidden={!active}>
        <div className="page-head">
          <div>
            <h1>日志</h1>
            <p>查阿里云日志服务（SLS）里的日志。</p>
          </div>
        </div>
        <div className="auto-empty" data-testid="logs-empty">
          <span className="auto-empty-ico">
            <Icon name="search" size={30} />
          </span>
          <p>还没有日志连接</p>
          <p style={{ fontSize: 12.5 }}>到「设置 → 连接 → 日志 SLS」里添加项目和 AccessKey，密钥只加密保存在本机，AI 也能用它帮你查日志。</p>
          <button className="btn primary" data-testid="logs-add" onClick={onManage}>
            去添加连接
          </button>
        </div>
      </div>
    );

  return (
    <div className="logs" data-testid="logs-page" hidden={!active}>
      <div className="logs-bar">
        <select className="input sm" data-testid="logs-conn" value={connId} onChange={e => setConnId(e.target.value)} title="日志连接">
          {(conns ?? []).map(c => (
            <option key={c.id} value={c.id}>
              {c.name}（{c.env}）
            </option>
          ))}
        </select>
        {!(conn?.fields.project ?? "").trim() && (
          <select className="input sm" data-testid="logs-project" value={project} onChange={e => (setProject(e.target.value), setLogstore(""), setRes(null), setLogs([]))} title="项目">
            {!projects.includes(project) && <option value={project}>{project || "（选择项目）"}</option>}
            {projects.map(p => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        )}
        <select className="input sm" data-testid="logs-store" value={logstore} onChange={e => setLogstore(e.target.value)} title="日志库">
          {!stores.includes(logstore) && <option value={logstore}>{logstore || "（选择日志库）"}</option>}
          {stores.map(s => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        <select className="input sm" data-testid="logs-range" value={range} onChange={e => setRange(e.target.value)} title="时间范围">
          {RANGES.map(r => (
            <option key={r.id} value={r.id}>
              {r.label}
            </option>
          ))}
          <option value="custom">自定义…</option>
        </select>
        {range === "custom" && (
          <>
            <input className="input sm" type="datetime-local" value={from} onChange={e => setFrom(e.target.value)} />
            <span className="muted">至</span>
            <input className="input sm" type="datetime-local" value={to} onChange={e => setTo(e.target.value)} />
          </>
        )}
        <label className="logs-rev" title="勾上：最新的日志在最上面">
          <input type="checkbox" checked={reverse} onChange={e => setReverse(e.target.checked)} /> 最新在前
        </label>
      </div>
      <div className="logs-bar">
        <input
          className="input mono"
          data-testid="logs-query"
          list="logs-hist"
          placeholder={`检索语句，如 ERROR and traceId:abc123；也可以 * | select count(*) 做统计（留空 = 全部）`}
          value={query}
          onChange={e => setQuery(e.target.value)}
          onKeyDown={e => e.key === "Enter" && void run()}
        />
        <datalist id="logs-hist">
          {hist.map(h => (
            <option key={h} value={h} />
          ))}
        </datalist>
        <button className="btn primary" data-testid="logs-run" disabled={busy || !conn || !project || !logstore} onClick={() => void run()}>
          {busy ? <span className="spinner" /> : <Icon name="search" size={14} />}查询
        </button>
      </div>
      {storeErr && (
        <div className="logs-note bad" data-testid="logs-store-err">
          取日志库列表失败：{storeErr}（{conn?.fields.logstore ? "仍可直接用默认日志库查询" : "请检查连接设置"}）
        </div>
      )}
      <div className="logs-body">
        {!res && !busy && <div className="logs-hint">选好日志库和时间范围，点「查询」。语法和阿里云控制台一致。</div>}
        {res && !res.ok && (
          <div className="logs-note bad" data-testid="logs-error">
            {res.error}
          </div>
        )}
        {res?.ok && (
          <div className="logs-stat" data-testid="logs-stat">
            {res.analytic ? `${logs.length} 行结果` : `已显示 ${logs.length} 条${logs.length % PAGE === 0 && logs.length > 0 ? "（可能还有更多）" : ""}`} · {res.elapsedMs} ms
            {res.progress === "Incomplete" && <span className="logs-warn">结果不完整，再点一次查询</span>}
            {fmtSlsTime(lastWin.current.from / 1000)} ~ {fmtSlsTime(lastWin.current.to / 1000)}
          </div>
        )}
        {res?.ok && logs.length === 0 && (
          <div className="logs-hint" data-testid="logs-none">
            没有查到日志。可以放宽时间范围，或检查语句（SLS 只能按建了索引的字段检索）。
          </div>
        )}
        {res?.ok && res.analytic && logs.length > 0 && (
          <div className="logs-table-wrap">
            <table className="logs-table" data-testid="logs-table">
              <thead>
                <tr>
                  {cols.map(c => (
                    <th key={c}>{c}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {logs.map((l, i) => (
                  <tr key={i}>
                    {cols.map(c => (
                      <td key={c} className="mono">
                        {l[c] ?? ""}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {res?.ok && !res.analytic && logs.length > 0 && (
          <div className="logs-list" data-testid="logs-list">
            {logs.map((l, i) => {
              const lv = levelOf(l);
              const txt = textOf(l);
              const isOpen = open.has(i);
              return (
                <Fragment key={i}>
                  <div className={`logs-row ${isOpen ? "open" : ""}`} data-testid="log-row" onClick={() => toggle(i)}>
                    <span className="logs-time mono">{fmtSlsTime(l.__time__)}</span>
                    {lv && <span className={`logs-lv ${/ERR|FATAL/.test(lv) ? "err" : /WARN/.test(lv) ? "warn" : ""}`}>{lv}</span>}
                    <span className="logs-msg mono">{txt || visible(l).filter(([k]) => k !== "__time__").map(([k, v]) => `${k}=${v}`).join(" ")}</span>
                  </div>
                  {isOpen && (
                    <div className="logs-detail" data-testid="log-detail">
                      <button className="btn sm ghost logs-copy" onClick={() => void navigator.clipboard.writeText(visible(l).map(([k, v]) => `${k}: ${v}`).join("\n"))}>
                        复制
                      </button>
                      {visible(l).map(([k, v]) => (
                        <div key={k} className="logs-kv">
                          <span className="logs-k">{k}</span>
                          <span className="logs-v mono">{k === "__time__" ? `${v}（${fmtSlsTime(v)}）` : v}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </Fragment>
              );
            })}
            {logs.length > 0 && logs.length % PAGE === 0 && (
              <button className="btn" data-testid="logs-more" disabled={busy} onClick={() => void run(true)}>
                {busy ? <span className="spinner" /> : null}加载更多
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
