import { memo, useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { Turn } from "../lib/chatStore";
import { activeIndex, railItems, shouldCollapseRail } from "../lib/turnRail";
import { Icon } from "./Icon";

/**
 * 对话右侧的「提问导航」：借鉴 Flowship 的做法——每一问一根短线，按轮次顺序铺满整条高度
 * （第 1 问在最上面、最后一问在最下面，位置稳定不漂移），当前所在的那根更长更亮；
 * 鼠标放上去显示这一问的摘要，点一下跳到那一问。
 * （旧做法是只显示当前附近 8 根的滑动窗口：轮次一多，短线不停换位、当前问还会掉出窗口，体验差。）
 *
 * 问数超过 24 时短线会糊成一段、悬停点不准，改收成一条脊（飞书文档 / Notion 大纲点那套）：
 * 展开按钮在脊的最上面，脊上仍按每一问一根刻度排满（照 Flowship 的样子，一眼能看出问答的密度和当前在哪），
 * 首问 / 尾问是可点的锚点，当前那根刻度用主题色点亮加长；
 * 悬停或点开弹出全量列表（编号 + 问 / 答摘要，当前问高亮），点任意一项跳转。
 */
export const TurnRail = memo(function TurnRail({ scroller, turns, onReveal }: { scroller: RefObject<HTMLElement | null>; turns: Turn[]; onReveal?: (id: string) => void }) {
  const items = useMemo(() => railItems(turns), [turns]);
  const [cur, setCur] = useState(0);
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const raf = useRef(0);
  const n = items.length;
  const collapsed = shouldCollapseRail(n);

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

  // 折叠态列表打开时，把当前问滚到列表中间（问数多时不用手动找自己在哪）
  useEffect(() => {
    if (!open || !collapsed) return;
    const panel = panelRef.current;
    const el = panel?.querySelector<HTMLElement>(`[data-idx="${cur}"]`);
    if (!panel || !el) return;
    panel.scrollTop = el.offsetTop - panel.clientHeight / 2 + el.clientHeight / 2;
  }, [open, collapsed, cur]);

  if (n < 2) return null;
  const go = (id: string) => {
    const node = scroller.current?.querySelector<HTMLElement>(`[data-turn="${CSS.escape(id)}"]`);
    // 任务页只挂最近几轮：点到更早的一问先让列表把它加载出来（由页面把那一轮展开再滚过去）
    if (node) node.scrollIntoView({ block: "start", behavior: "smooth" });
    else onReveal?.(id);
  };

  const tickCard = (it: (typeof items)[number], i: number) => (
    <span className="tr-card">
      <b>
        {i + 1}. {it.ask}
      </b>
      {it.reply && <em>{it.reply}</em>}
    </span>
  );

  if (collapsed) {
    return (
      <div
        className="turn-rail-wrap"
        onMouseEnter={() => setOpen(true)}
        onMouseLeave={() => {
          if (!pinned) setOpen(false);
        }}
        onKeyDown={e => {
          if (e.key === "Escape") {
            setPinned(false);
            setOpen(false);
          }
        }}
        onBlur={e => {
          if (!pinned && !e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false);
        }}
      >
        <nav
          className="turn-rail collapsed"
          aria-label="提问导航"
          data-testid="turn-rail"
          style={{ "--tr-gap": `${100 / Math.max(1, n - 1)}%` } as React.CSSProperties}
        >
          <button
            type="button"
            className="tr-expand"
            data-testid="turn-rail-expand"
            aria-expanded={open}
            aria-label={`展开提问时间线，共 ${n} 项`}
            title={`提问时间线（${n} 项）`}
            onClick={() => {
              if (pinned) {
                setPinned(false);
                setOpen(false);
              } else {
                setPinned(true);
                setOpen(true);
              }
            }}
            onFocus={() => setOpen(true)}
          >
            <Icon name="timeline" size={15} />
          </button>
          <button
            type="button"
            className={`tr-tick${cur === 0 ? " on" : ""}`}
            data-testid="turn-rail-tick"
            aria-label={`第 1 问：${items[0]!.ask}`}
            onClick={() => go(items[0]!.id)}
          >
            <span className="tr-line" />
            {tickCard(items[0]!, 0)}
          </button>
          <span className="tr-spine-ticks" aria-hidden="true">
            {items.map((it, i) =>
              i === 0 || i === n - 1 ? null : (
                <span key={it.id} className={`tr-dot${i === cur ? " on" : ""}`} style={{ top: `${(i / (n - 1)) * 100}%` }} />
              ),
            )}
          </span>
          <button
            type="button"
            className={`tr-tick last${cur === n - 1 ? " on" : ""}`}
            data-testid="turn-rail-tick"
            aria-label={`第 ${n} 问：${items[n - 1]!.ask}`}
            onClick={() => go(items[n - 1]!.id)}
          >
            <span className="tr-line" />
            {tickCard(items[n - 1]!, n - 1)}
          </button>
        </nav>
        {open && (
          <div className="tr-panel" ref={panelRef} data-testid="turn-rail-panel">
            <div className="tr-panel-head">
              提问时间线 <span>{n} 项 · 点任意一问跳转</span>
            </div>
            {items.map((it, i) => (
              <button
                key={it.id}
                type="button"
                data-idx={i}
                className={`tr-panel-item${i === cur ? " on" : ""}`}
                onClick={() => {
                  go(it.id);
                  setPinned(false);
                  setOpen(false);
                }}
              >
                <span className="tr-panel-no">{i + 1}</span>
                <span className="tr-panel-body">
                  <b>{it.ask}</b>
                  {it.reply && <em>{it.reply}</em>}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <nav className="turn-rail" aria-label="提问导航" data-testid="turn-rail">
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
