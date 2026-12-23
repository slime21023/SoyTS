/** 需要啟動或關閉的元件。signal 中止代表逾時，元件應放棄等待。 */
export interface Lifecycle {
  start?(signal: AbortSignal): Promise<void>;
  stop?(signal: AbortSignal): Promise<void>;
}

/**
 * 依陣列順序啟動，回傳的 stop 依反向順序關閉。
 * 任一元件啟動失敗時，先關閉已啟動的元件，再丟出原本的錯誤。
 */
export async function startAll(
  parts: readonly Lifecycle[],
  signal: AbortSignal,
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
    // 啟動的 signal 可能已經中止，清理時不沿用。
    await stop(new AbortController().signal).catch(() => {});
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
