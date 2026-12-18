import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

/** 离底部不到这么多像素，就算「停在底部」 */
const NEAR_PX = 48;

export interface StickOptions {
  /** 内容在变（流式输出、新事件）时跟着往下滚的依赖：只有用户停在底部才滚，往上翻过历史就不动 */
  follow?: readonly unknown[];
  /** 这个值变了就强制回到底部并重新「贴底」：切换对话 / 任务、用户自己发了新消息 */
  force?: unknown;
}

/**
 * 对话列表的滚动：
 * - 本来就停在底部：内容变多（AI 在输出）、输入框被拖高、窗口变矮，都继续贴着底部；
 * - 用户往上翻看历史：不再把人拽回底部（以前每来一个事件就往下跳，根本没法看上面）；
 * - 切换对话 / 任务、用户自己发新消息：回到底部。进入时内容可能还没长到最终高度
 *   （图片 / Markdown 晚到），孩子的高度一变就继续贴底，直到最终停在最新消息处。
 * 往上滚的判断不等 scroll 事件：滚轮向上、触摸拖动、PageUp / Home / 方向键向上，一发生就松开「贴底」，避免内容刚好在两次滚动之间变长又被拽回去。
 */
export function useStickBottom(ref: RefObject<HTMLElement | null>, opts: StickOptions = {}): void {
  const stuck = useRef(true);
  const follow = opts.follow ?? [];

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const near = () => el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_PX;
    const onScroll = () => {
      stuck.current = near();
    };
    const release = () => {
      stuck.current = false;
    };
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY < 0) release();
    };
    let touchY = 0;
    const onTouchStart = (e: TouchEvent) => {
      touchY = e.touches[0]?.clientY ?? 0;
    };
    const onTouchMove = (e: TouchEvent) => {
      const y = e.touches[0]?.clientY ?? touchY;
      if (y > touchY) release(); // 手指往下拖 = 内容往上走 = 在看更早的内容
      touchY = y;
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "PageUp" || e.key === "Home" || e.key === "ArrowUp") release();
    };
    // 内容晚到长高（图片加载、Markdown 排完）、窗口变矮 / 输入框被拖高导致列表变短：
    // 停在底部的继续贴着底部。盯的是列表孩子（每一轮）的高度，不只是容器本身——
    // 容器高度不变时 scrollHeight 照样变大，只看容器尺寸会漏掉晚到的内容。
    let raf = 0;
    const pinSoon = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (stuck.current) el.scrollTop = el.scrollHeight;
      });
    };
    const ro =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(() => pinSoon());
    ro?.observe(el);
    for (const c of Array.from(el.children)) ro?.observe(c);
    // 新一轮挂上来后也要盯它的高度
    const mo =
      typeof MutationObserver === "undefined"
        ? undefined
        : new MutationObserver(muts => {
            for (const m of muts) {
              for (const n of Array.from(m.addedNodes)) if (n instanceof Element) ro?.observe(n);
              for (const n of Array.from(m.removedNodes)) if (n instanceof Element) ro?.unobserve(n);
            }
            pinSoon();
          });
    mo?.observe(el, { childList: true });
    el.addEventListener("scroll", onScroll, { passive: true });
    el.addEventListener("wheel", onWheel, { passive: true });
    el.addEventListener("touchstart", onTouchStart, { passive: true });
    el.addEventListener("touchmove", onTouchMove, { passive: true });
    el.addEventListener("keydown", onKey);
    // 进入时 force 的布局 effect 已经贴了一次底：这里只许把「贴底」补上，不许因为首帧内容没长完就解开
    if (near()) stuck.current = true;
    pinSoon();
    return () => {
      el.removeEventListener("scroll", onScroll);
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("keydown", onKey);
      ro?.disconnect();
      mo?.disconnect();
      if (raf) cancelAnimationFrame(raf);
    };
  }, [ref]);

  // 切换 / 用户发新消息：回到底部并重新贴底（布局后立刻滚，不闪一下）；
  // 内容还要继续长（晚到的图片 / Markdown）时布局后两帧再补滚到最终高度
  useLayoutEffect(() => {
    const el = ref.current;
    stuck.current = true;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        if (stuck.current) el.scrollTop = el.scrollHeight;
      });
    });
    return () => {
      cancelAnimationFrame(raf1);
      if (raf2) cancelAnimationFrame(raf2);
    };
  }, [ref, opts.force]);

  // 内容变多：只有停在底部才跟着滚
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && stuck.current) el.scrollTop = el.scrollHeight;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ref, ...follow]);
}

/** 当前是否在底部附近（给「跳到最新消息」按钮用）：内容变多时靠 deps 重新判断，滚动时随时更新 */
export function useAtBottom(ref: RefObject<HTMLElement | null>, deps: readonly unknown[] = []): boolean {
  const [at, setAt] = useState(true);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const check = () => setAt(el.scrollHeight - el.scrollTop - el.clientHeight < 80);
    check();
    el.addEventListener("scroll", check, { passive: true });
    const ro = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(check);
    ro?.observe(el);
    return () => {
      el.removeEventListener("scroll", check);
      ro?.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ref, ...deps]);
  return at;
}
