import { memo, useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { Turn } from "../lib/chatStore";
import { activeIndex, railItems, railWindow } from "../lib/turnRail";

/** 导航最多同时显示这么多根短线：上百轮时只显示当前附近一段，更早 / 更晚的折叠成省略按钮（点一下翻一屏） */
export const RAIL_MAX = 8;

/**
 * 对话右侧的「提问导航」：每个提问一根短横线，当前所在的那根更长更亮；
 * 鼠标放上去显示这一问和回答的摘要，点一下跳到那一问。提问不到 2 个不显示。
 * 问数多时只显示当前附近最多 RAIL_MAX 条，前面 / 后面折叠成 `···` 按钮，点击往前 / 往后翻一屏。
 */
export const TurnRail = memo(function TurnRail({ scroller, turns, onReveal }: { scroller: RefObject<HTMLElement | null>; turns: Turn[]; onReveal?: (id: string) => void }) {
  const items = useMemo(() => railItems(turns), [turns]);
  const [cur, setCur] = useState(0);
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

  if (n < 2) return null;
  const go = (id: string) => {
    const node = scroller.current?.querySelector<HTMLElement>(`[data-turn="${CSS.escape(id)}"]`);
    if (node) node.scrollIntoView({ block: "start", behavior: "smooth" });
    // 任务页只挂最近几轮：点到更早的一问先让列表把它加载出来（由页面把那一轮展开再滚过去）
    else onReveal?.(id);
  };

  const win = railWindow(cur, n, RAIL_MAX);
  const hiddenEarly = win.start;
  const hiddenLate = n - win.end;

  return (
    <nav className="turn-rail" aria-label="提问导航" data-testid="turn-rail">
      {hiddenEarly > 0 && (
        <button
          type="button"
          className="tr-tick tr-fold"
          onClick={() => go(items[win.start - 1]!.id)}
          aria-label={`更早还有 ${hiddenEarly} 问，点击往前翻`}
          data-testid="turn-rail-fold-early"
        >
          <span className="tr-dots">···</span>
          <span className="tr-card">
            <b>更早还有 {hiddenEarly} 问</b>
            <em>已折叠；点击往前翻一屏</em>
          </span>
        </button>
      )}
      {items.slice(win.start, win.end).map((it, k) => {
        const i = win.start + k;
        return (
          <button
            key={it.id}
            type="button"
            className={`tr-tick${i === cur ? " on" : ""}`}
            onClick={() => go(it.id)}
            aria-label={`第 ${i + 1} 问：${it.ask}`}
            data-testid="turn-rail-tick"
          >
            <span className="tr-line" />
            <span className="tr-card">
              <b>{it.ask}</b>
              {it.reply && <em>{it.reply}</em>}
            </span>
          </button>
        );
      })}
      {hiddenLate > 0 && (
        <button
          type="button"
          className="tr-tick tr-fold"
          onClick={() => go(items[win.end]!.id)}
          aria-label={`更晚还有 ${hiddenLate} 问，点击往后翻`}
          data-testid="turn-rail-fold-late"
        >
          <span className="tr-dots">···</span>
          <span className="tr-card">
            <b>更晚还有 {hiddenLate} 问</b>
            <em>已折叠；点击往后翻一屏</em>
          </span>
        </button>
      )}
    </nav>
  );
});
