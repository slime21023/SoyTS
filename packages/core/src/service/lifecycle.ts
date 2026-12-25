/**
 * A part that has to be started or stopped. When `signal` aborts, time is up, and the part should
 * stop waiting.
 */
export interface Lifecycle {
  start?(signal: AbortSignal): Promise<void>;
  stop?(signal: AbortSignal): Promise<void>;
}

export interface StartOptions {
  /**
   * Time allowed for stopping the parts that have started after one fails. Defaults to 8 seconds.
   */
  rollbackTimeoutMs?: number;
  /**
   * Called before the first part starts, to register shutdown signals. The `stop` it receives also
   * works during startup: it interrupts startup and stops the parts that have started, and startAll
   * throws.
   */
  onShutdown?: (stop: (signal: AbortSignal) => Promise<void>) => void;
}

/**
 * Starts parts in order. The returned `stop` stops them in reverse.
 *
 * If one fails to start, the ones that have started are stopped, and the original error is thrown.
 * A part that was given up on but still starts within the cleanup time is stopped too.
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
  // If `stop` is called during startup, cleanup uses its deadline.
  let shutdownSignal: AbortSignal | undefined;
  const cleanup = Promise.withResolvers<void>();
  // If nobody calls `stop`, errors during cleanup aren't reported separately.
  cleanup.promise.catch(() => {});

  /** `abandoned` is the part that was still starting when startup was given up. */
  async function close(stopSignal: AbortSignal, abandoned?: Promise<void>): Promise<void> {
    const errors: unknown[] = [];
    const attempt = async (work: () => Promise<void> | undefined) => {
      try {
        await abortable(work(), stopSignal);
      } catch (error) {
        errors.push(error);
      }
    };
    // Runs alongside the others, so that a stuck start doesn't use up their time.
    const late = attempt(() => abandoned);
    // If one part fails or takes too long, the others still have to stop.
    for (const part of started.splice(0).reverse()) await attempt(() => part.stop?.(stopSignal));
    await late;
    if (errors.length > 0) throw new AggregateError(errors, "Failed to stop parts");
  }

  async function stop(stopSignal: AbortSignal): Promise<void> {
    if (!starting) return close(stopSignal);
    shutdownSignal ??= stopSignal;
    interrupt.abort(new Error("Shutdown was requested during startup"));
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
    // The startup signal might have aborted already, so cleanup doesn't use it. It still needs a
    // time limit, or a stuck stop() would keep the failure from ever being reported. Not
    // AbortSignal.timeout, because its timer doesn't keep the process alive.
    const deadline = new AbortController();
    const timer = setTimeout(
      () => deadline.abort(new Error("Cleanup timed out")),
      rollbackTimeoutMs,
    );
    const until = shutdownSignal ?? deadline.signal;
    const abandoned = current;
    // A part that fails to start cleans up after itself. Stop it only if it starts after all.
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

/** Keeps the caller from waiting forever for a part that ignores the signal. */
function abortable(work: Promise<void> | undefined, signal: AbortSignal): Promise<void> {
  if (work === undefined) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}
