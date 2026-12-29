import { memo, useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { Turn } from "../lib/chatStore";
import { activeIndex, fmtClock, groupRailItems, railBuckets, railItems } from "../lib/turnRail";
import { Icon } from "./Icon";

/**
 * 对话右侧的提问导航（照 Flowship，两态）：
 * - 折叠态：顶部一个列表按钮，下面一列短虚线（问不多时每问一根；几百问时按段聚合、每槽一根，
 *   不聚合每槽只剩一两像素会糊成整条竖片），当前所在的槽更长更白；鼠标放上去显示摘要卡，点一下跳过去；
 * - 展开态：点顶部按钮弹出「提问时间线」面板——按日期分组、每行 时间+问题，当前所在行高亮，
 *   打开时自动滚到当前行，点行跳过去并收起面板。
 */
export const TurnRail = memo(function TurnRail({ scroller, turns, onReveal }: { scroller: RefObject<HTMLElement | null>; turns: Turn[]; onReveal?: (id: string) => void }) {
  const items = useMemo(() => railItems(turns), [turns]);
  const buckets = useMemo(() => railBuckets(items), [items]);
  const groups = useMemo(() => groupRailItems(items), [items]);
  const [cur, setCur] = useState(0);
  const [open, setOpen] = useState(false);
  const navRef = useRef<HTMLElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const curRef = useRef(cur);
  curRef.current = cur;
  const raf = useRef(0);
  const n = items.length;

  const measure = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const base = el.getBoundingClientRect().top;
    const tops = items.map(it => {
      const node = el.querySelector<HTMLElement>(`[data-turn="${CSS.escape(it.id)}"]`);
      return node ? node.getBoundingClientRect().top - base : Infinity;
    });
    // 滚到底了就算最后一问（最后一问的回答很长时，它的顶部早就滚出去了，这样底部也能高亮最后一根）
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 4;
    setCur(atBottom && n > 0 ? n - 1 : activeIndex(tops, 0));
  }, [scroller, items, n]);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const on = () => {
      cancelAnimationFrame(raf.current);
      raf.current = requestAnimationFrame(measure);
    };
    el.addEventListener("scroll", on, { passive: true });
    on();
    return () => {
      el.removeEventListener("scroll", on);
      cancelAnimationFrame(raf.current);
    };
  }, [scroller, measure]);

  // 面板打开时：把当前行滚到列表中间；Esc / 点导航以外的区域关闭
  useEffect(() => {
    if (!open) return;
    const list = listRef.current;
    const row = list?.querySelector<HTMLElement>(`[data-idx="${curRef.current}"]`);
    if (list && row) {
      const lr = list.getBoundingClientRect();
      const rr = row.getBoundingClientRect();
      list.scrollTop += rr.top - lr.top - (lr.height - rr.height) / 2;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onDown = (e: MouseEvent) => {
      if (navRef.current && !navRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDown);
    };
  }, [open]);

  if (n < 2) return null;
  const go = (id: string) => {
    const node = scroller.current?.querySelector<HTMLElement>(`[data-turn="${CSS.escape(id)}"]`);
    // 任务页只挂最近几轮：点到更早的一问先让列表把它加载出来（由页面把那一轮展开再滚过去）
    if (node) node.scrollIntoView({ block: "start", behavior: "smooth" });
    else onReveal?.(id);
  };

  return (
    <nav
      ref={navRef}
      className={`turn-rail${open ? " open" : ""}`}
      aria-label="提问导航"
      data-testid="turn-rail"
      style={{ "--tr-lh": buckets.length > 40 ? "2.5px" : "3px" } as React.CSSProperties}
    >
      <button
        type="button"
        className="tr-toggle"
        data-testid="turn-rail-toggle"
        title="提问时间线"
        aria-label="提问时间线"
        aria-expanded={open}
        onClick={() => setOpen(o => !o)}
      >
        <Icon name="list" size={14} />
      </button>
      <div className="tr-ticks">
        {buckets.map(b => {
          const multi = b.end - b.start > 1;
          return (
            <button
              key={b.item.id}
              type="button"
              className={`tr-tick${cur >= b.start && cur < b.end ? " on" : ""}`}
              data-testid="turn-rail-tick"
              aria-label={multi ? `第 ${b.start + 1} 到第 ${b.end} 问` : `第 ${b.start + 1} 问：${b.item.ask}`}
              onClick={() => go(b.item.id)}
            >
              <span className="tr-line" />
              <span className="tr-card">
                <b>{multi ? `第 ${b.start + 1}–${b.end} 问` : `${b.start + 1}. ${b.item.ask}`}</b>
                {multi ? <em>{b.item.ask}</em> : b.item.reply ? <em>{b.item.reply}</em> : null}
              </span>
            </button>
          );
        })}
      </div>
      {open && (
        <div className="tr-panel" role="dialog" aria-label="提问时间线" data-testid="turn-rail-panel">
          <div className="tr-panel-head">
            <b>提问时间线</b>
            <span>{n} 项</span>
          </div>
          <div className="tr-panel-list" ref={listRef}>
            {groups.map((g, gi) => (
              <div key={gi}>
                {g.label && <div className="tr-group">{g.label}</div>}
                {g.rows.map(({ item: it, idx }) => (
                  <button
                    key={it.id}
                    type="button"
                    className={`tr-row${idx === cur ? " on" : ""}`}
                    data-testid="turn-rail-row"
                    data-idx={idx}
                    onClick={() => {
                      go(it.id);
                      setOpen(false);
                    }}
                  >
                    <span className="tr-row-time">{fmtClock(it.at)}</span>
                    <span className="tr-row-text">{it.text}</span>
                  </button>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}
    </nav>
  );
});

/** 不在底部时浮在右下角的「跳到最新消息」按钮：对话长时不用手动滚到底（借鉴 Flowship） */
export function JumpToBottom({ scroller, show }: { scroller: RefObject<HTMLElement | null>; show: boolean }) {
  if (!show) return null;
  return (
    <button
      type="button"
      className="jump-bottom"
      data-testid="jump-to-bottom"
      title="跳到最新消息"
      onClick={() => {
        const el = scroller.current;
        if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
      }}
    >
      <Icon name="down" size={13} /> 最新消息
    </button>
  );
}
