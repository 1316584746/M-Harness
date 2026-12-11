import { useLayoutEffect, useRef, useState } from "react";
import { daysIn, formatDt, monthGrid, nowDt, shiftMonth, type Dt, type DtKind } from "../lib/dateTimeEdit";

const WEEK = ["一", "二", "三", "四", "五", "六", "日"];

/**
 * 日期 / 时间选择弹层（数据表格里编辑时间字段用）：月历 + 时分秒 + 「现在」。
 * 用 fixed 定位贴着锚点元素，下面放不下就翻到上面；点里面的东西不会让外面的输入框失焦提交（外层按容器统一处理失焦）。
 */
export function DateTimePicker({
  kind,
  value,
  anchor,
  onChange,
  onDone,
}: {
  kind: DtKind;
  value: Dt | undefined;
  /** 贴着谁弹出来 */
  anchor: HTMLElement | null;
  onChange: (v: Dt) => void;
  /** 点了「确定」，或者选了一个日期（只选日期时） */
  onDone: () => void;
}) {
  const cur = value ?? nowDt();
  const [view, setView] = useState({ y: cur.y, mo: cur.mo });
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (!anchor || !box.current) return;
    const a = anchor.getBoundingClientRect();
    const b = box.current.getBoundingClientRect();
    const top = a.bottom + 4 + b.height > window.innerHeight ? Math.max(4, a.top - 4 - b.height) : a.bottom + 4;
    const left = Math.max(4, Math.min(a.left, window.innerWidth - b.width - 4));
    setPos({ left, top });
  }, [anchor, kind]);

  const set = (patch: Partial<Dt>) => {
    const next = { ...cur, ...patch };
    next.d = Math.min(next.d, daysIn(next.y, next.mo));
    onChange(next);
  };
  const num = (v: string, max: number) => Math.max(0, Math.min(max, Math.floor(Number(v) || 0)));
  const showDate = kind !== "time";
  const showTime = kind !== "date";

  return (
    <div ref={box} className="dtp" data-testid="dtp" tabIndex={-1} style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999 }} onMouseDown={e => e.target instanceof HTMLInputElement || e.preventDefault()}>
      {showDate && (
        <>
          <div className="dtp-head">
            <button type="button" title="上一月" data-testid="dtp-prev" onClick={() => setView(v => shiftMonth(v.y, v.mo, -1))}>
              ‹
            </button>
            <span>
              {view.y} 年 {view.mo} 月
            </span>
            <button type="button" title="下一月" data-testid="dtp-next" onClick={() => setView(v => shiftMonth(v.y, v.mo, 1))}>
              ›
            </button>
          </div>
          <div className="dtp-grid">
            {WEEK.map(w => (
              <span key={w} className="dtp-wk">
                {w}
              </span>
            ))}
            {monthGrid(view.y, view.mo).map((c, i) => {
              const on = value && c.y === cur.y && c.mo === cur.mo && c.d === cur.d;
              return (
                <button
                  key={i}
                  type="button"
                  className={`dtp-day${c.inMonth ? "" : " out"}${on ? " on" : ""}`}
                  data-testid="dtp-day"
                  data-date={`${c.y}-${c.mo}-${c.d}`}
                  onClick={() => {
                    set({ y: c.y, mo: c.mo, d: c.d });
                    if (!showTime) onDone();
                  }}
                >
                  {c.d}
                </button>
              );
            })}
          </div>
        </>
      )}
      {showTime && (
        <div className="dtp-time">
          <input type="number" min={0} max={23} value={cur.h} data-testid="dtp-h" onChange={e => set({ h: num(e.target.value, 23) })} />
          <b>:</b>
          <input type="number" min={0} max={59} value={cur.mi} data-testid="dtp-mi" onChange={e => set({ mi: num(e.target.value, 59) })} />
          <b>:</b>
          <input type="number" min={0} max={59} value={cur.s} data-testid="dtp-s" onChange={e => set({ s: num(e.target.value, 59) })} />
        </div>
      )}
      <div className="dtp-foot">
        <button type="button" data-testid="dtp-now" onClick={() => onChange({ ...nowDt(), tail: cur.tail })}>
          现在
        </button>
        <span className="dtp-preview">{value ? formatDt(value, kind) : ""}</span>
        <button
          type="button"
          className="primary"
          data-testid="dtp-ok"
          onClick={() => {
            if (!value) onChange(cur);
            onDone();
          }}
        >
          确定
        </button>
      </div>
    </div>
  );
}
