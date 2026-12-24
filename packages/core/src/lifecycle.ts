/** 需要啟動或關閉的元件。signal 中止代表逾時，元件應放棄等待。 */
export interface Lifecycle {
  start?(signal: AbortSignal): Promise<void>;
  stop?(signal: AbortSignal): Promise<void>;
}

export interface StartOptions {
  /** 啟動失敗後清理已啟動元件的時限，預設 8 秒。 */
  rollbackTimeoutMs?: number;
}

/**
 * 依陣列順序啟動，回傳的 stop 依反向順序關閉。
 * 任一元件啟動失敗時，先關閉已啟動的元件，再丟出原本的錯誤。
 */
export async function startAll(
  parts: readonly Lifecycle[],
  signal: AbortSignal,
  { rollbackTimeoutMs = 8_000 }: StartOptions = {},
): Promise<Required<Pick<Lifecycle, "stop">>> {
  const started: Lifecycle[] = [];

  async function stop(stopSignal: AbortSignal): Promise<void> {
    const errors: unknown[] = [];
    // 一個元件失敗或逾時，其他元件仍要關閉。
    for (const part of started.splice(0).reverse()) {
      try {
        await abortable(part.stop?.(stopSignal), stopSignal);
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length > 0) throw new AggregateError(errors, "元件關閉失敗");
  }

  try {
    for (const part of parts) {
      signal.throwIfAborted();
      await abortable(part.start?.(signal), signal);
      started.push(part);
    }
  } catch (error) {
    // 啟動的 signal 可能已經中止，清理時不沿用。仍要有時限，否則卡住的 stop 會讓
    // 啟動失敗永遠回報不出去。不用 AbortSignal.timeout：它的計時器不會讓程序存活。
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(new Error("清理逾時")), rollbackTimeoutMs);
    await stop(deadline.signal).catch(() => {});
    clearTimeout(timer);
    throw error;
  }
  return { stop };
}

/** 元件忽略 signal 時，也不讓呼叫端一直等下去。 */
function abortable(work: Promise<void> | undefined, signal: AbortSignal): Promise<void> {
  if (work === undefined) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}
