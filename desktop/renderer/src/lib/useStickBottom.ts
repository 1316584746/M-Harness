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
 * 「贴底」是用户意图，只由手势解除（滚轮上滚、触摸下拉、PageUp/Home、拖滚动条），
 * 绝不从 scroll 事件反推位置：程序化滚动的 scroll 事件会延迟到内容又长一截之后才派发，
 * 按位置反推曾把刚贴好的底误判成「已离开」，导致重进页面后停在最上面、再也不跟随（2026-12-23 实测复现）。
 * 元素晚挂载（数据后到、切任务重挂）时在 layout effect 里把真实节点记进 state，出现就补挂监听并贴底。
 */
export function useStickBottom(ref: RefObject<HTMLElement | null>, opts: StickOptions = {}): void {
  const stuck = useRef(true);
  const follow = opts.follow ?? [];
  const force = opts.force;
  // 元素后到才拿得到：每帧布局后核对一次节点身份，变了就记下来（effect 依赖它重跑）
  const [el, setEl] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (ref.current !== el) setEl(ref.current);
  });

  useEffect(() => {
    if (!el) return;
    const near = () => el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_PX;
    // 只许 scroll 事件把「贴底」重新打开（用户自己滚回底部附近），不许它关掉——关只能由手势关（下面）
    const onScroll = () => {
      if (near()) stuck.current = true;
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
      if (!el.clientHeight) return; // 页面藏着（hidden）时不处理，免得把别的页面的按键误当成翻历史
      if (e.key === "PageUp" || e.key === "Home") release();
      else if (e.key === "ArrowUp") {
        const t = e.target as HTMLElement | null;
        // 输入框里按上键是改字，不是翻历史，别误松开贴底
        if (!(t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t?.isContentEditable)) release();
      }
    };
    // 抓住滚动条拖动 = 在翻历史（命中滚动条时 pointerdown 的 target 就是容器本身，且横坐标在客户区之外）
    const onPointerDown = (e: PointerEvent) => {
      if (e.target === el && e.offsetX >= el.clientWidth) release();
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
    el.addEventListener("pointerdown", onPointerDown, { passive: true });
    window.addEventListener("keydown", onKey);
    // 进入时 force 的布局 effect 已经贴了一次底：这里只许把「贴底」补上，不许因为首帧内容没长完就解开
    if (near()) stuck.current = true;
    pinSoon();
    return () => {
      el.removeEventListener("scroll", onScroll);
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKey);
      ro?.disconnect();
      mo?.disconnect();
      if (raf) cancelAnimationFrame(raf);
    };
  }, [el]);

  // 切换 / 用户发新消息 / 元素刚出现：回到底部并重新贴底（布局后立刻滚，不闪一下）；
  // 内容还要继续长（晚到的图片 / Markdown）时布局后两帧再补滚到最终高度
  useLayoutEffect(() => {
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
  }, [el, force]);

  // 内容变多：只有停在底部才跟着滚
  useLayoutEffect(() => {
    if (el && stuck.current) el.scrollTop = el.scrollHeight;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [el, ...follow]);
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
