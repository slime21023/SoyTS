import { HttpError } from "./errors.ts";

export interface Limits {
  /** Largest request body in bytes. Defaults to 1 MiB. Infinity means no limit. */
  maxBodyBytes: number;
  /**
   * Time the steps and handler have to respond. Defaults to 30 seconds. Infinity means no limit.
   */
  timeoutMs: number;
}

export const defaultLimits: Limits = { maxBodyBytes: 1024 * 1024, timeoutMs: 30_000 };

// The maximum of setTimeout. Anything longer fires at once.
const maxTimeoutMs = 2 ** 31 - 1;

export function assertLimits({ maxBodyBytes, timeoutMs }: Limits): void {
  if (!(maxBodyBytes >= 0)) throw new RangeError(`Invalid maxBodyBytes: ${maxBodyBytes}`);
  if (!(timeoutMs > 0 && (timeoutMs <= maxTimeoutMs || timeoutMs === Infinity))) {
    throw new RangeError(`timeoutMs must be from 1 to ${maxTimeoutMs}, or Infinity: ${timeoutMs}`);
  }
}

export function bodyTooLarge(maxBytes: number): HttpError {
  return new HttpError(413, { detail: `The body is larger than ${maxBytes} bytes` });
}

/**
 * Returns the request with its limits: reading a body that's too large throws a 413, and a timeout
 * aborts the signal. Call clear() at the end to stop the timer.
 */
export function limitRequest(request: Request, { maxBodyBytes, timeoutMs }: Limits) {
  const deadline = new AbortController();
  // Not AbortSignal.any, because creating one per request costs about 20% of the throughput on
  // Node.js.
  const combined = new AbortController();
  const follow = () => combined.abort(request.signal.reason);
  if (request.signal.aborted) follow();
  else request.signal.addEventListener("abort", follow, { once: true });
  const expire = () => {
    const error = new HttpError(503, { detail: "The request timed out" });
    deadline.abort(error);
    combined.abort(error);
  };
  const timer = timeoutMs === Infinity ? undefined : setTimeout(expire, timeoutMs);

  const init: RequestInit & { duplex?: "half" } = {
    method: request.method,
    headers: request.headers,
    signal: combined.signal,
  };
  if (request.body !== null) {
    init.body = limitStream(request, maxBodyBytes);
    init.duplex = "half";
  }

  return {
    request: new Request(request.url, init),
    signal: combined.signal,
    /** Aborts the signal. Does nothing if it has already aborted. */
    abort: (reason: unknown) => combined.abort(reason),
    deadline: deadline.signal,
    clear: () => clearTimeout(timer),
  };
}

/**
 * Counts the size while reading and doesn't trust Content-Length. It asks the source for data only
 * when someone reads.
 */
function limitStream(request: Request, maxBytes: number): ReadableStream<Uint8Array> {
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let size = 0;
  return new ReadableStream(
    {
      async pull(controller) {
        reader ??= (request.body as ReadableStream<Uint8Array>).getReader();
        // Reading fails because the client didn't send a complete body, through a disconnect or bad
        // framing. That isn't the server's fault.
        const { done, value } = await reader.read().catch((cause) => {
          throw new HttpError(400, { detail: "The request body is incomplete", cause });
        });
        if (done) return controller.close();
        size += value.byteLength;
        // Don't call cancel(). Some runtimes would disconnect, and the client wouldn't get the 413.
        if (size > maxBytes) return controller.error(bodyTooLarge(maxBytes));
        controller.enqueue(value);
      },
    },
    { highWaterMark: 0 },
  );
}

/**
 * Whether the client disconnected before the time limit. A timeout has an HttpError as its reason,
 * and whichever came first counts. Nobody is waiting for the response then, so a failure isn't a
 * server error.
 */
export function clientGone(signal: AbortSignal): boolean {
  return signal.aborted && !(signal.reason instanceof HttpError);
}

/**
 * Waits for `work`, but gives up when the signal aborts. The work itself isn't stopped. With
 * `yieldFirst`, it waits one more turn of the event loop after the abort and uses the result if the
 * work finishes in that time.
 */
export function until<T>(
  work: () => Promise<T>,
  signal: AbortSignal,
  { yieldFirst = false } = {},
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const giveUp = () => reject(signal.reason);
    const abort = () => (yieldFirst ? void setTimeout(giveUp, 0) : giveUp());
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    // Don't start new work after an abort, unless the caller wants it to have one turn.
    if (signal.aborted && !yieldFirst) return;
    work()
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", abort));
  });
}
