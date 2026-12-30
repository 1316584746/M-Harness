/**
 * 运行失败的自动重试策略（全产品一套，不按提供方写死）：
 * 连接 / 服务端临时问题才值得原地重试；鉴权、额度、模型不存在这类确定性失败重试也没用，直接失败。
 * 最多重试 3 次，间隔逐次拉长（2s / 4s / 8s）；重试期间由调用方把「第几次」推到对话框过程流里，
 * 耗尽后按失败处理，并把重试次数带回结果（RunResult.retries）供界面红色失败框说明。
 */

/** 最多自动重试几次（不含首次尝试） */
export const MAX_RETRIES = 3;

/** 每次重试前的等待（毫秒），第 n 次重试等 delays[n-1]，超出取最后一个 */
export const RETRY_DELAYS_MS = [2000, 4000, 8000];

/** 一次操作试满后抛出的错误：带上实际重试了几次和最后一次的原始错误 */
export class RetryExhaustedError extends Error {
  readonly retriesUsed: number;
  readonly causeError: unknown;
  constructor(retriesUsed: number, causeError: unknown) {
    super(errorMessage(causeError));
    this.name = "RetryExhaustedError";
    this.retriesUsed = retriesUsed;
    this.causeError = causeError;
  }
}

/** 从任意抛出的东西里取一句话错误信息 */
export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  return err == null ? "" : String(err);
}

/** 这次失败实际重试了几次（没走 withRetry / 首次就失败为 0） */
export function retriesUsedOf(err: unknown): number {
  return err instanceof RetryExhaustedError ? err.retriesUsed : 0;
}

/** 展示用错误信息：试满时取最后一次失败的原文，否则原样 */
export function causeMessageOf(err: unknown): string {
  return errorMessage(err instanceof RetryExhaustedError ? err.causeError : err);
}

const NON_RETRYABLE =
  /已中断|abort|cancel|长时间只有思考|运行超时，已自动停下|\b401\b|\b403\b|\b402\b|unauthori[sz]ed|forbidden|invalid[ _-]?(api[ _-]?)?key|not signed in|signed in|未登录|请先登录|需要登录|login required|authentication required|sign ?in required|quota|usage limit|insufficient|余额|额度|rate.?limit|too many requests|\b429\b|model.*(not found|does not exist|unavailable|invalid)|模型.*(不存在|不可用|不支持)|unknown model|找不到命令|无法启动|ENOENT|not recognized as an internal|不是内部或外部命令|command not found|未安装 @cursor\/sdk|Cannot find (module|package)|\b400\b|invalid request|参数错误/i;

const RETRYABLE =
  /network|ECONN|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|EPIPE|socket hang|fetch failed|deadline|time(d)? ?out|unavailable|\b50[234]\b|repeated resume attempts|no progress|stream (closed|ended)|disconnect|connection (reset|closed|lost)|\bEOF\b|服务繁忙|暂时不可用|请稍后再试/i;

/**
 * 这次失败值不值得原地重试：只有连接 / 服务端临时问题（断线、流中断、5xx、单次调用超时…）算；
 * 已中断、鉴权/登录、额度、模型或命令不存在、明确标了 fatal 的，都直接失败。
 */
export function isRetryableRunError(err: unknown): boolean {
  const o = err as { fatal?: unknown; isRetryable?: unknown; code?: unknown } | null;
  if (o?.fatal === true) return false;
  // 结构化标记优先于文案正则（借鉴 Flowship 的错误分类）：下层明确标了不可重试就别翻案；
  // gRPC 16=UNAUTHENTICATED、7=PERMISSION_DENIED 是鉴权类确定性失败，文案再像网络问题也不重试
  if (o?.isRetryable === false) return false;
  if (o?.code === 16 || o?.code === 7) return false;
  const s = errorMessage(err);
  if (!s) return false;
  if (NON_RETRYABLE.test(s)) return false;
  if (o?.isRetryable === true) return true;
  return RETRYABLE.test(s);
}

/** 等 ms 毫秒；期间被中断就提前结束（醒来后由调用方按 signal.aborted 处理） */
export function retrySleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (!ms || ms <= 0) return Promise.resolve();
  return new Promise(resolve => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

export interface RetryOptions {
  signal?: AbortSignal;
  /** 最多重试几次；不给用 MAX_RETRIES */
  maxRetries?: number;
  /** 每次重试前的等待（毫秒）；不给用 RETRY_DELAYS_MS */
  delaysMs?: number[];
  /** 自定义是否值得重试（不给用 isRetryableRunError）；抛错时已重试次数由回调参数给出 */
  shouldRetry?: (err: unknown, retriesUsed: number) => boolean;
  /** 每次真正重试前调用（retries 从 1 起）：调用方负责把「第几次」显示到对话框 */
  onRetry?: (retries: number, err: unknown) => void | Promise<void>;
  /** 睡眠实现（测试注入用）；不给用 retrySleep */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

/**
 * 执行 fn 并在「值得重试 + 没被中断 + 没超上限」时按退避间隔重跑同一个操作。
 * 成功返回 { value, retries }（retries = 期间重试的次数）；试满后抛 RetryExhaustedError；
 * 不值得重试 / 被中断时原样抛第一次遇到的错误（不包装，方便调用方按中断处理）。
 */
export async function withRetry<T>(fn: (attempt: number) => Promise<T>, opts: RetryOptions = {}): Promise<{ value: T; retries: number }> {
  const max = opts.maxRetries ?? MAX_RETRIES;
  const delays = opts.delaysMs?.length ? opts.delaysMs : RETRY_DELAYS_MS;
  const sleep = opts.sleep ?? retrySleep;
  let retries = 0;
  for (;;) {
    try {
      return { value: await fn(retries), retries };
    } catch (err) {
      if (opts.signal?.aborted) throw err;
      const can = retries < max && (opts.shouldRetry ? opts.shouldRetry(err, retries) : isRetryableRunError(err));
      if (!can) {
        if (retries > 0) throw new RetryExhaustedError(retries, err);
        throw err;
      }
      retries++;
      try {
        await opts.onRetry?.(retries, err);
      } catch {
        /* 显示重试提示失败不该中断重试本身 */
      }
      await sleep(delays[retries - 1] ?? delays[delays.length - 1] ?? 8000, opts.signal);
      if (opts.signal?.aborted) throw err;
    }
  }
}
