import { memo, useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { Turn } from "../lib/chatStore";
import { activeIndex, railItems } from "../lib/turnRail";
import { Icon } from "./Icon";

/**
 * 对话右侧的提问导航（照 Flowship）：每一问一根短线，按轮次顺序铺满整条高度
 * （第 1 问在最上面、最后一问在最下面，位置稳定不漂移），当前所在的那根更长更亮；
 * 鼠标放上去显示这一问的摘要卡，点一下跳到那一问。
 * 问数很多时短线只是压得更密（线高随密度变细），不收折叠、不弹列表——和 Flowship 一样。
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
    // 任务页只挂最近几轮：点到更早的一问先让列表把它加载出来（由页面把那一轮展开再滚过去）
    if (node) node.scrollIntoView({ block: "start", behavior: "smooth" });
    else onReveal?.(id);
  };

  return (
    <nav
      className="turn-rail"
      aria-label="提问导航"
      data-testid="turn-rail"
      style={{ "--tr-lh": n > 60 ? "2px" : n > 24 ? "2.5px" : "3px" } as React.CSSProperties}
    >
      {items.map((it, i) => (
        <button
          key={it.id}
          type="button"
          className={`tr-tick${i === cur ? " on" : ""}`}
          data-testid="turn-rail-tick"
          aria-label={`第 ${i + 1} 问：${it.ask}`}
          onClick={() => go(it.id)}
        >
          <span className="tr-line" />
          <span className="tr-card">
            <b>
              {i + 1}. {it.ask}
            </b>
            {it.reply && <em>{it.reply}</em>}
          </span>
        </button>
      ))}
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
