/** 需要啟動或關閉的元件。signal 中止代表逾時，元件應放棄等待。 */
export interface Lifecycle {
  start?(signal: AbortSignal): Promise<void>;
  stop?(signal: AbortSignal): Promise<void>;
}

export interface StartOptions {
  /** 啟動失敗後清理已啟動元件的時限，預設 8 秒。 */
  rollbackTimeoutMs?: number;
  /**
   * 啟動第一個元件之前呼叫，用來註冊關閉訊號。傳入的 stop 在啟動期間也能用：
   * 它會中止啟動、關閉已啟動的元件，startAll 則丟出錯誤。
   */
  onShutdown?: (stop: (signal: AbortSignal) => Promise<void>) => void;
}

/**
 * 依陣列順序啟動，回傳的 stop 依反向順序關閉。
 * 任一元件啟動失敗時，先關閉已啟動的元件，再丟出原本的錯誤。
 * 放棄等待的元件若在清理時限內啟動完成，也會關閉。
 */
export async function startAll(
  parts: readonly Lifecycle[],
  signal: AbortSignal,
  { rollbackTimeoutMs = 8_000, onShutdown }: StartOptions = {},
): Promise<Required<Pick<Lifecycle, "stop">>> {
  const started: Lifecycle[] = [];
  const interrupt = new AbortController();
  const startSignal = AbortSignal.any([signal, interrupt.signal]);
  let starting = true;
  // 啟動期間呼叫 stop 時，清理改用它的期限。
  let shutdownSignal: AbortSignal | undefined;
  const cleanup = Promise.withResolvers<void>();
  // 沒有人呼叫 stop 時，清理的錯誤不另外回報。
  cleanup.promise.catch(() => {});

  /** abandoned 是啟動到一半就不再等的元件。 */
  async function close(stopSignal: AbortSignal, abandoned?: Promise<void>): Promise<void> {
    const errors: unknown[] = [];
    const attempt = async (work: () => Promise<void> | undefined) => {
      try {
        await abortable(work(), stopSignal);
      } catch (error) {
        errors.push(error);
      }
    };
    // 和其他元件同時進行，卡住的啟動才不會用完大家的時間。
    const late = attempt(() => abandoned);
    // 一個元件失敗或逾時，其他元件仍要關閉。
    for (const part of started.splice(0).reverse()) await attempt(() => part.stop?.(stopSignal));
    await late;
    if (errors.length > 0) throw new AggregateError(errors, "元件關閉失敗");
  }

  async function stop(stopSignal: AbortSignal): Promise<void> {
    if (!starting) return close(stopSignal);
    shutdownSignal ??= stopSignal;
    interrupt.abort(new Error("啟動期間收到關閉要求"));
    await abortable(cleanup.promise, stopSignal);
  }

  let current: { part: Lifecycle; work: Promise<void> | undefined } | undefined;
  try {
    onShutdown?.(stop);
    for (const part of parts) {
      startSignal.throwIfAborted();
      current = { part, work: part.start?.(startSignal) };
      await abortable(current.work, startSignal);
      current = undefined;
      started.push(part);
    }
    interrupt.signal.throwIfAborted();
    starting = false;
  } catch (error) {
    // 啟動的 signal 可能已經中止，清理時不沿用。仍要有時限，否則卡住的 stop 會讓
    // 啟動失敗永遠回報不出去。不用 AbortSignal.timeout：它的計時器不會讓程序存活。
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(new Error("清理逾時")), rollbackTimeoutMs);
    const until = shutdownSignal ?? deadline.signal;
    const abandoned = current;
    // 啟動本身失敗的元件由它自己清理，只有後來啟動成功的才要關閉。
    const late = abandoned?.work?.then(
      () => abandoned.part.stop?.(until),
      () => {},
    );
    await close(until, late).then(cleanup.resolve, cleanup.reject);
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
