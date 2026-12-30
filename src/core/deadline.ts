/**
 * 可暂停的运行超时。
 * AI 等操作人回答问题 / 批准写操作的时间不是它在干活，不应该算进「整次运行的超时」里：
 * 否则人离开几分钟，回来就看到「运行超时，已自动停止」，前面做的全白费。
 * 暂停期间时钟停住；为防止界面上没人看到提问导致任务永远卡着，累计暂停时间有上限，超过后时钟照常往前走。
 */
export class PausableDeadline {
  readonly signal: AbortSignal;
  private ctrl = new AbortController();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private capTimer: ReturnType<typeof setTimeout> | undefined;
  private left: number;
  private startedAt = 0;
  private pausedAt = 0;
  private pausedTotal = 0;
  private depth = 0;
  private done = false;

  constructor(
    ms: number,
    private maxPauseMs = 60 * 60_000,
  ) {
    this.left = ms;
    this.signal = this.ctrl.signal;
    this.start();
  }

  /** 正在等操作人（提问 / 批准）吗：这段时间不算「在干活」，其它看门狗也应豁免 */
  get paused(): boolean {
    return this.depth > 0;
  }

  private start() {
    this.startedAt = Date.now();
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.ctrl.abort(new DOMException("The operation timed out.", "TimeoutError"));
    }, Math.max(0, this.left));
    // 不用 unref：整轮时限是硬兜底，定时器在 dispose/resume 时统一清理，ref 不会拖住进程退出
  }

  private stop() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  /** 开始等人：时钟暂停。返回的函数用来恢复（可重复调用，只生效一次）；多处同时等人时，全部恢复后才继续走表 */
  pause(): () => void {
    if (this.done || this.signal.aborted) return () => {};
    if (this.depth++ === 0) {
      this.left -= Date.now() - this.startedAt;
      this.stop();
      this.pausedAt = Date.now();
      const budget = this.maxPauseMs - this.pausedTotal;
      this.capTimer = setTimeout(() => this.resumeAll(), Math.max(0, budget));
    }
    let used = false;
    return () => {
      if (used) return;
      used = true;
      if (this.depth > 0 && --this.depth === 0) this.resumeClock();
    };
  }

  private resumeAll() {
    if (this.depth === 0) return;
    this.depth = 0;
    this.resumeClock();
  }

  private resumeClock() {
    if (this.capTimer) clearTimeout(this.capTimer);
    this.capTimer = undefined;
    this.pausedTotal += Date.now() - this.pausedAt;
    if (!this.done && !this.signal.aborted) this.start();
  }

  /** 运行结束：清掉定时器 */
  dispose() {
    this.done = true;
    this.stop();
    if (this.capTimer) clearTimeout(this.capTimer);
    this.capTimer = undefined;
  }

  /** 包一个会等人的异步函数：等的时候暂停时钟 */
  wrap<A extends unknown[], R>(fn: (...a: A) => Promise<R>): (...a: A) => Promise<R> {
    return async (...a: A) => {
      const resume = this.pause();
      try {
        return await fn(...a);
      } finally {
        resume();
      }
    };
  }
}
