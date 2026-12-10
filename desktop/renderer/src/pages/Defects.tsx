import { useEffect, useMemo, useRef, useState } from "react";
import { ENTRY_NAME, SOURCE_NAME, defectKey, type Defect, type DefectTransitions, type DefectsResult } from "../../../shared/defects";
import { api } from "../api";
import { Icon } from "../components/Icon";
import { batchOptions, batchSummary, runBatch, type BatchOption } from "../lib/defectBatch";

const hhmm = (ms: number) => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
const day = (ms: number) => {
  const d = new Date(ms);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
};

/** 状态的颜色：待处理偏黄、处理中偏蓝、已解决偏绿 */
function statusClass(s: string): string {
  if (/resolved|已解决|已修复|待验证|待测试|完成/i.test(s)) return "ok";
  if (/progress|处理中|修复中|进行中|开发中/i.test(s)) return "run";
  if (/open|new|待处理|待办|未开始|新建|待修复|reopen/i.test(s)) return "warn";
  return "";
}

/** 指派给我的缺陷：飞书项目的缺陷 / 钉钉待办；能直接流转状态 */
export function Defects({ result }: { result: DefectsResult | null }) {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  /** 刚进来时哪些是新的：只在这一次打开里高亮，随后标记为已看 */
  const fresh = useRef(new Set<string>());
  for (const d of result?.items ?? []) if (d.isNew) fresh.current.add(defectKey(d));

  useEffect(() => {
    if (result?.enabled && result.items.some(d => d.isNew)) void api.defectsSeen();
  }, [result]);
  // 打开页面时也刷新一次，拿最新的
  useEffect(() => {
    void api.defectsRefresh();
  }, []);

  const source = result?.source ?? "feishu";
  const items = result?.items ?? [];
  const statuses = useMemo(() => {
    const m = new Map<string, number>();
    for (const d of items) m.set(d.status, (m.get(d.status) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [items]);
  const shown = useMemo(() => {
    const k = q.trim().toLowerCase();
    const l = items.filter(d => (!status || d.status === status) && (!k || `${d.title} ${d.space ?? ""} ${d.reporter ?? ""} ${d.id}`.toLowerCase().includes(k)));
    // 这次打开后新来的排最前，其余保持原来的（最近更新在前）顺序
    return l.sort((a, b) => Number(fresh.current.has(defectKey(b))) - Number(fresh.current.has(defectKey(a))));
  }, [items, status, q]);

  const refresh = async () => {
    setBusy(true);
    setMsg(null);
    await api.defectsRefresh();
    setBusy(false);
  };

  // 多选：勾选若干个缺陷，一次把它们流转到同一个状态
  const [multi, setMulti] = useState(false);
  const [sel, setSel] = useState<Set<string>>(new Set());
  // 刷新后已经不在列表里的（流转走了 / 被删了）从选中里去掉
  useEffect(() => {
    const live = new Set(items.map(defectKey));
    setSel(s => (s.size && [...s].some(k => !live.has(k)) ? new Set([...s].filter(k => live.has(k))) : s));
  }, [items]);
  const toggleSel = (k: string) =>
    setSel(s => {
      const n = new Set(s);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });
  const leaveMulti = () => {
    setMulti(false);
    setSel(new Set());
  };

  return (
    <section className="auto bug" data-testid="defects">
      <div className="auto-inner">
        <header className="auto-head">
          <div>
            <h1>{ENTRY_NAME[source]}</h1>
            {result?.ok && (
              <div className="bug-sub" data-testid="defect-sub">
                {result.user ? `指派给 ${result.user} · ` : ""}共 {items.length} 个待处理 · 更新于 {hhmm(result.at)}
              </div>
            )}
          </div>
          <div className="bug-head-acts">
            {items.length > 0 && (
              <button className={`btn ${multi ? "on" : ""}`} data-testid="defect-multi" onClick={() => (multi ? leaveMulti() : setMulti(true))}>
                <Icon name="check" size={14} /> {multi ? "退出多选" : "多选"}
              </button>
            )}
            <button className="btn" data-testid="defect-refresh" disabled={busy} onClick={() => void refresh()}>
              {busy ? <span className="spinner" /> : <Icon name="refresh" size={14} />} 刷新
            </button>
          </div>
        </header>

        {result && !result.ok && (
          <div className="px-msg bad" data-testid="defect-error">
            {SOURCE_NAME[source]}取数失败：{result.error}
            {items.length > 0 && "（下面是上一次的结果）"}
          </div>
        )}
        {result?.warnings && result.warnings.length > 0 && (
          <div className="px-msg warn" data-testid="defect-warn" title={result.warnings.join("\n")}>
            有 {result.warnings.length} 个空间没查成功：{result.warnings[0]}
          </div>
        )}
        {msg && (
          <div className={`px-msg ${msg.ok ? "ok" : "bad"}`} data-testid="defect-msg">
            {msg.text}
          </div>
        )}

        {statuses.length > 1 && (
          <div className="auto-tabs" role="tablist">
            <button className={`auto-tab ${status === "" ? "on" : ""}`} data-testid="defect-filter" onClick={() => setStatus("")}>
              全部<span className="auto-count">{items.length}</span>
            </button>
            {statuses.map(([s, n]) => (
              <button key={s} className={`auto-tab ${status === s ? "on" : ""}`} data-testid="defect-filter" onClick={() => setStatus(status === s ? "" : s)}>
                {s}
                <span className="auto-count">{n}</span>
              </button>
            ))}
          </div>
        )}
        <label className="auto-search">
          <Icon name="search" size={14} />
          <input data-testid="defect-search" placeholder="搜索标题、空间、提出人" value={q} onChange={e => setQ(e.target.value)} />
        </label>

        {multi && (
          <BatchBar
            shown={shown.map(defectKey)}
            sel={sel}
            titleOf={k => items.find(d => defectKey(d) === k)?.title ?? k}
            onSelect={ks => setSel(new Set(ks))}
            onDone={m => (setMsg(m), void api.defectsRefresh())}
            onKeep={ks => setSel(new Set(ks))}
          />
        )}

        {result && result.ok && shown.length === 0 && (
          <div className="auto-empty" data-testid="defect-empty">
            <span className="auto-empty-ico">
              <Icon name="bug" size={34} />
            </span>
            <p>{q || status ? "没有找到匹配的问题" : source === "feishu" ? "没有指派给你的待处理缺陷" : "没有未完成的待办"}</p>
          </div>
        )}
        {!result && (
          <div className="auto-empty">
            <span className="spinner" />
          </div>
        )}

        <div className="auto-list">
          {shown.map(d => (
            <DefectCard
              key={defectKey(d)}
              d={d}
              isNew={fresh.current.has(defectKey(d))}
              onDone={t => (setMsg(t), void api.defectsRefresh())}
              {...(multi ? { select: { on: sel.has(defectKey(d)), toggle: () => toggleSel(defectKey(d)) } } : {})}
            />
          ))}
        </div>
      </div>
    </section>
  );
}

/** 多选时顶上的一条：已选几个、全选 / 清空，以及「批量流转状态」（先取各缺陷能去的状态，按目标状态合并，选一个确认后一个个流转） */
function BatchBar({
  shown,
  sel,
  titleOf,
  onSelect,
  onDone,
  onKeep,
}: {
  shown: string[];
  sel: Set<string>;
  titleOf: (key: string) => string;
  onSelect: (keys: string[]) => void;
  onDone: (m: { ok: boolean; text: string }) => void;
  onKeep: (keys: string[]) => void;
}) {
  const [phase, setPhase] = useState<"idle" | "loading" | "ready" | "running">("idle");
  const [opts, setOpts] = useState<BatchOption[]>([]);
  const [skippedLoad, setSkippedLoad] = useState(0);
  const [pick, setPick] = useState<BatchOption | null>(null);
  const [prog, setProg] = useState({ done: 0, total: 0 });
  const keys = [...sel];
  const allOn = shown.length > 0 && shown.every(k => sel.has(k));

  // 选的变了：之前取到的「能流转到哪」作废
  useEffect(() => {
    if (phase === "ready") reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sel]);
  const reset = () => {
    setPhase("idle");
    setOpts([]);
    setPick(null);
    setSkippedLoad(0);
  };

  const load = async () => {
    setPhase("loading");
    const trs: Record<string, Awaited<ReturnType<typeof api.defectsTransitions>> | undefined> = {};
    // 一个一个取（飞书项目有频率限制）
    for (const k of keys) trs[k] = await api.defectsTransitions(k).catch(() => undefined);
    const r = batchOptions(keys, trs);
    setOpts(r.options);
    setSkippedLoad(r.failed.length);
    setPick(null);
    setPhase("ready");
  };

  const run = async () => {
    if (!pick) return;
    const target = pick;
    const total = Object.keys(target.ids).length;
    setPhase("running");
    setProg({ done: 0, total });
    const r = await runBatch(target, (k, id) => api.defectsTransition(k, id), (done, t) => setProg({ done, total: t }));
    const sum = batchSummary(target.name, r, titleOf, keys.length - total);
    onDone(sum);
    // 失败的留着选中，方便再试；成功的流转走了，从选中里去掉
    onKeep(r.failed.map(f => f.key));
    reset();
  };

  return (
    <div className="bug-batch" data-testid="defect-batch-bar">
      <label className="bug-batch-all">
        <input type="checkbox" data-testid="defect-select-all" checked={allOn} disabled={phase === "running"} onChange={() => onSelect(allOn ? [] : shown)} />
        全选
      </label>
      <span className="muted" data-testid="defect-selected">
        已选 {sel.size} 个
      </span>
      {sel.size > 0 && phase === "idle" && (
        <>
          <button className="btn sm primary" data-testid="defect-batch" onClick={() => void load()}>
            <Icon name="right" size={12} /> 批量流转状态
          </button>
          <button className="btn sm" data-testid="defect-clear" onClick={() => onSelect([])}>
            清空
          </button>
        </>
      )}
      {phase === "loading" && (
        <span className="muted" data-testid="defect-batch-loading">
          <span className="spinner" /> 正在查这 {keys.length} 个缺陷能流转到哪些状态…
        </span>
      )}
      {phase === "ready" && (
        <div className="bug-batch-panel" data-testid="defect-batch-panel">
          {opts.length === 0 ? (
            <span className="muted" data-testid="defect-batch-none">
              选中的缺陷没有共同可以流转到的状态{skippedLoad ? `（有 ${skippedLoad} 个没取到可流转状态）` : ""}，可以少选几个再试
            </span>
          ) : (
            <>
              <span className="muted">流转到 →</span>
              {opts.map(o => {
                const n = Object.keys(o.ids).length;
                return (
                  <button key={o.name} className={`btn sm ${pick?.name === o.name ? "primary" : ""}`} data-testid="defect-batch-opt" data-name={o.name} onClick={() => setPick(o)} title={n < keys.length ? `${keys.length} 个里有 ${n} 个能流转到「${o.name}」，其余会跳过` : `${n} 个都可以`}>
                    {o.name}
                    <span className="auto-count">{n === keys.length ? n : `${n}/${keys.length}`}</span>
                  </button>
                );
              })}
            </>
          )}
          {pick && (
            <span className="bug-confirm">
              把 {Object.keys(pick.ids).length} 个缺陷的状态改为「{pick.name}」？
              {Object.keys(pick.ids).length < keys.length ? `（另外 ${keys.length - Object.keys(pick.ids).length} 个不能流转到它，会跳过）` : ""}
              <button className="btn sm primary" data-testid="defect-batch-confirm" onClick={() => void run()}>
                确认
              </button>
            </span>
          )}
          <button className="btn sm" data-testid="defect-batch-cancel" onClick={reset}>
            取消
          </button>
        </div>
      )}
      {phase === "running" && (
        <span className="muted" data-testid="defect-batch-progress">
          <span className="spinner" /> 正在流转 {prog.done}/{prog.total}…
        </span>
      )}
    </div>
  );
}

function DefectCard({ d, isNew, onDone, select }: { d: Defect; isNew: boolean; onDone: (m: { ok: boolean; text: string }) => void; select?: { on: boolean; toggle: () => void } }) {
  const key = defectKey(d);
  const [panel, setPanel] = useState<"closed" | "loading" | "open">("closed");
  const [tr, setTr] = useState<DefectTransitions | null>(null);
  const [pick, setPick] = useState<{ id: string; name: string } | null>(null);
  const [doing, setDoing] = useState(false);
  const [err, setErr] = useState("");

  const toggle = async () => {
    if (panel !== "closed") {
      setPanel("closed");
      setPick(null);
      return;
    }
    setPanel("loading");
    setErr("");
    setTr(await api.defectsTransitions(key));
    setPanel("open");
  };
  const run = async () => {
    if (!pick) return;
    setDoing(true);
    setErr("");
    const r = await api.defectsTransition(key, pick.id);
    setDoing(false);
    if (r.ok) {
      setPanel("closed");
      setPick(null);
      onDone({ ok: true, text: `「${d.title}」已流转到 ${pick.name}` });
    } else if (/已经不存在/.test(r.error ?? "")) {
      // 缺陷已被删除 / 移走：别再留在列表里，刷新一下并说明
      setPanel("closed");
      setPick(null);
      onDone({ ok: false, text: `「${d.title}」${r.error}` });
    } else setErr(r.error ?? "流转失败");
  };

  const when = d.created ?? d.updated;
  return (
    <article
      className={`auto-card bug-card ${select ? "selectable" : ""} ${select?.on ? "picked" : ""}`}
      data-testid="defect-item"
      data-id={d.id}
      data-new={isNew ? "1" : undefined}
      // 多选时点卡片任意处（链接除外）都能勾选 / 取消
      onClick={select ? e => !(e.target as HTMLElement).closest("a,button,input") && select.toggle() : undefined}
    >
      <div className="auto-row">
        {select && <input type="checkbox" className="bug-check" data-testid="defect-check" aria-label={`选择「${d.title}」`} checked={select.on} onChange={select.toggle} />}
        <div className="auto-main">
          <div className="auto-name">
            {isNew && (
              <span className="bug-new" data-testid="defect-new">
                新
              </span>
            )}
            <b data-testid="defect-title" title={d.title}>
              {d.title}
            </b>
          </div>
          <div className="auto-meta">
            {d.priority && <span className="bug-pri">{d.priority}</span>}
            {d.space && (
              <span>
                {d.space}
                {d.typeName ? ` · ${d.typeName}` : ""}
              </span>
            )}
            {d.reporter && <span>{d.reporter} 提出</span>}
            {when && <span>{day(when)}</span>}
            {d.due && <span>截止 {day(d.due)}</span>}
            {d.severity && <span>严重程度 {d.severity}</span>}
          </div>
        </div>
        <div className="auto-acts">
          <span className={`chip ${statusClass(d.status)}`} data-testid="defect-status">
            {d.status}
          </span>
          {!select && (
            <button className={`btn sm ${panel !== "closed" ? "on" : ""}`} data-testid="defect-flow" onClick={() => void toggle()}>
              {panel === "loading" ? <span className="spinner" /> : <Icon name="right" size={12} />} 流转状态
            </button>
          )}
          {d.url && (
            <a className="btn sm icon" href={d.url} target="_blank" rel="noreferrer" title={`在${d.source === "feishu" ? "飞书项目" : "钉钉"}里打开`} data-testid="defect-open">
              <Icon name="link" size={13} />
            </a>
          )}
        </div>
      </div>

      {panel === "open" && tr && (
        <div className="bug-flow" data-testid="defect-flow-panel">
          {!tr.ok ? (
            <div className="muted" data-testid="defect-flow-err">
              {tr.error}
              {d.url && (
                <>
                  ，
                  <a className="link" href={d.url} target="_blank" rel="noreferrer">
                    去原系统处理
                  </a>
                </>
              )}
            </div>
          ) : tr.items.length === 0 ? (
            <div className="muted">当前状态没有可流转的下一步</div>
          ) : (
            <>
              <span className="muted">
                {tr.current ?? d.status} →
              </span>
              {tr.items.map(t => (
                <button
                  key={t.id}
                  className={`btn sm ${pick?.id === t.id ? "primary" : ""}`}
                  data-testid="defect-to"
                  data-id={t.id}
                  disabled={doing || !!t.needsForm}
                  title={t.needsForm ? "这个流转需要填写表单，请到原系统里操作" : `流转到 ${t.name}`}
                  onClick={() => setPick({ id: t.id, name: t.name })}
                >
                  {t.name}
                  {t.needsForm ? "（需填表单）" : ""}
                </button>
              ))}
            </>
          )}
          {pick && (
            <span className="bug-confirm">
              将状态改为「{pick.name}」？
              <button className="btn sm primary" data-testid="defect-confirm" disabled={doing} onClick={() => void run()}>
                {doing ? <span className="spinner" /> : null} 确认
              </button>
              <button className="btn sm" data-testid="defect-cancel" disabled={doing} onClick={() => setPick(null)}>
                取消
              </button>
            </span>
          )}
          {err && (
            <div className="px-msg bad bug-err" data-testid="defect-flow-fail">
              {err}
            </div>
          )}
        </div>
      )}
    </article>
  );
}
