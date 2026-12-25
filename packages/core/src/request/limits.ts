import { HttpError } from "./errors.ts";

export interface Limits {
  /** 請求 body 的位元組上限。Infinity 代表不限制。 */
  maxBodyBytes: number;
  /** 路由 middleware 與 handler 要在這段時間內回應。Infinity 代表不限制。 */
  timeoutMs: number;
}

export const defaultLimits: Limits = { maxBodyBytes: 1024 * 1024, timeoutMs: 30_000 };

// setTimeout 的上限。超過會立刻觸發。
const maxTimeoutMs = 2 ** 31 - 1;

export function assertLimits({ maxBodyBytes, timeoutMs }: Limits): void {
  if (!(maxBodyBytes >= 0)) throw new RangeError(`maxBodyBytes 不能是 ${maxBodyBytes}`);
  if (!(timeoutMs > 0 && (timeoutMs <= maxTimeoutMs || timeoutMs === Infinity))) {
    throw new RangeError(`timeoutMs 要是 1 到 ${maxTimeoutMs} 或 Infinity：${timeoutMs}`);
  }
}

export function bodyTooLarge(maxBytes: number): HttpError {
  return new HttpError(413, { detail: `body 超過 ${maxBytes} 位元組` });
}

/**
 * 回傳套上限制的請求：讀 body 超過上限時丟出 413，逾時時中止 signal。
 * 用完要呼叫 clear() 停掉計時器。
 */
export function limitRequest(request: Request, { maxBodyBytes, timeoutMs }: Limits) {
  const deadline = new AbortController();
  // 不用 AbortSignal.any：在 Node 上每個請求都建立一個，吞吐量會少約兩成。
  const combined = new AbortController();
  const follow = () => combined.abort(request.signal.reason);
  if (request.signal.aborted) follow();
  else request.signal.addEventListener("abort", follow, { once: true });
  const expire = () => {
    const error = new HttpError(503, { detail: "處理逾時" });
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
    /** 中止 signal。已經中止就沒有作用。 */
    abort: (reason: unknown) => combined.abort(reason),
    deadline: deadline.signal,
    clear: () => clearTimeout(timer),
  };
}

/** 邊讀邊計算大小，不信任 Content-Length。有人讀才向來源要資料。 */
function limitStream(request: Request, maxBytes: number): ReadableStream<Uint8Array> {
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let size = 0;
  return new ReadableStream(
    {
      async pull(controller) {
        reader ??= (request.body as ReadableStream<Uint8Array>).getReader();
        // 讀不到是因為用戶端沒把 body 送完整（斷線或格式錯誤），不是伺服器的錯誤。
        const { done, value } = await reader.read().catch((cause) => {
          throw new HttpError(400, { detail: "請求的 body 不完整", cause });
        });
        if (done) return controller.close();
        size += value.byteLength;
        // 不呼叫 cancel()：有些運行時會直接斷線，用戶端就收不到 413。
        if (size > maxBytes) return controller.error(bodyTooLarge(maxBytes));
        controller.enqueue(value);
      },
    },
    { highWaterMark: 0 },
  );
}

/**
 * 用戶端是否在時限之前就離線。逾時的理由是 HttpError，以先發生的為準。
 * 這時候的失敗沒有人在等，不算伺服器錯誤。
 */
export function clientGone(signal: AbortSignal): boolean {
  return signal.aborted && !(signal.reason instanceof HttpError);
}

/**
 * 等 work 完成，signal 中止就放棄等待。work 本身不會被停止。
 * yieldFirst 讓中止後多等一輪事件迴圈，work 能在這之內結束就用它的結果。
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
    // 已經中止就不再開始新的工作，除非呼叫端要讓它先跑一輪。
    if (signal.aborted && !yieldFirst) return;
    work()
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", abort));
  });
}
