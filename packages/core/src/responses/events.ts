import type { Base } from "../request/context.ts";
import { abortOnShutdown, logStreamError } from "../request/exchange.ts";
import type { InferInput, StandardSchemaV1 } from "../steps/standard-schema.ts";
import { validate } from "../steps/validation.ts";

type Schemas = Readonly<Record<string, StandardSchemaV1>>;

type EventFrom<S extends Schemas> = {
  [K in keyof S & string]: { event: K; data: InferInput<S[K]>; id?: string };
}[keyof S & string];

/** 可以送出的一個事件：`EventOf<typeof OrderEvents>`。id 讓用戶端重新連線時接續。 */
export type EventOf<E extends { readonly schemas: Schemas }> = EventFrom<E["schemas"]>;

/** 產生文件需要的部分。 */
export interface EventSchemas {
  readonly schemas: Schemas;
}

/** respond() 的結果。createApp 用它確認內容經過 schema 過濾。 */
export class EventStream<out S extends Schemas = Schemas> extends Response {
  readonly schemas: S;

  constructor(schemas: S, body: ReadableStream<Uint8Array>) {
    super(body, {
      headers: {
        "content-type": "text/event-stream",
        "cache-control": "no-store",
        // nginx 預設會先緩衝回應。
        "x-accel-buffering": "no",
      },
    });
    this.schemas = schemas;
  }
}

/** 宣告好的一組事件，同時放進 `responses` 和用來回應。 */
export interface Events<S extends Schemas = Schemas> extends EventSchemas {
  readonly schemas: S;
  /**
   * 以 Server-Sent Events 回應。每筆資料依 schema 驗證並過濾，不合格就中斷連線。
   * 用戶端離線或服務關閉時 c.signal 會中止，來源等待資料時要使用它，否則不會停止。
   */
  respond(
    c: Pick<Base, "request" | "signal">,
    source: () => AsyncIterable<EventFrom<S>>,
  ): EventStream<S>;
}

export interface EventsOptions {
  /** 沒有事件時多久送一次註解，避免代理切斷安靜的連線。預設 15 秒。 */
  heartbeatMs?: number;
}

const encoder = new TextEncoder();
// 換行會讓用戶端看到偽造的欄位，含有 NUL 的 id 會被忽略。
const unsafe = /[\r\n\0]/;

/** 宣告可以送出哪些事件，鍵是事件名稱，值是資料的 schema。 */
export function events<const S extends Schemas>(
  schemas: S,
  { heartbeatMs = 15_000 }: EventsOptions = {},
): Events<S> {
  for (const name of Object.keys(schemas)) {
    if (name === "" || unsafe.test(name)) throw new TypeError(`事件名稱不合法：${name}`);
  }
  if (!(heartbeatMs > 0 && heartbeatMs < 2 ** 31)) {
    throw new RangeError(`heartbeatMs 不能是 ${heartbeatMs}`);
  }

  async function encode({ event, data, id }: EventFrom<S>): Promise<Uint8Array> {
    const schema = Object.hasOwn(schemas, event) ? schemas[event] : undefined;
    if (!schema) throw new TypeError(`沒有宣告事件 ${event}`);
    if (id !== undefined && unsafe.test(id)) throw new TypeError("事件的 id 不可包含換行");
    const json = JSON.stringify(await validate(schema, data));
    if (json === undefined) throw new TypeError(`事件 ${event} 的資料不能轉成 JSON`);
    const idLine = id === undefined ? "" : `id: ${id}\n`;
    return encoder.encode(`event: ${event}\n${idLine}data: ${json}\n\n`);
  }

  return {
    schemas,
    respond: ({ request, signal }, source) =>
      new EventStream(schemas, stream(request, signal, source, encode, heartbeatMs)),
  };
}

type Settled<T> = { next: IteratorResult<T> } | { error: unknown };

function stream<T>(
  request: Request,
  signal: AbortSignal,
  source: () => AsyncIterable<T>,
  encode: (event: T) => Promise<Uint8Array>,
  heartbeatMs: number,
): ReadableStream<Uint8Array> {
  let iterator: AsyncIterator<T> | undefined;
  let waiting = false;
  let settled: Settled<T> | undefined;
  // 不用 Promise.race：長時間的連線會在同一個 promise 上不斷累積等待者。
  let wake = () => {};
  let forget = () => {};

  const onAbort = () => wake();
  const settle = (result: Settled<T>) => {
    waiting = false;
    settled = result;
    wake();
  };
  const finish = () => {
    signal.removeEventListener("abort", onAbort);
    forget();
    // 來源還在等資料時，return 要等它醒來才會完成，所以不等結果。
    Promise.resolve(iterator?.return?.()).catch(() => {});
  };

  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        // HEAD 請求不會讀取，來源也就不會開始。
        if (!iterator) {
          signal.addEventListener("abort", onAbort);
          forget = abortOnShutdown(request);
          iterator = source()[Symbol.asyncIterator]();
          // 立刻送出一行註解，否則 header 可能要等到第一個事件才送出。
          controller.enqueue(encoder.encode(": open\n\n"));
          return;
        }
        if (!settled && !waiting && !signal.aborted) {
          waiting = true;
          iterator.next().then(
            (next) => settle({ next }),
            (error) => settle({ error }),
          );
        }
        if (!settled && !signal.aborted) {
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, heartbeatMs);
            wake = () => {
              clearTimeout(timer);
              resolve();
            };
          });
        }
        // 中止也會讓來源丟出錯誤，這時候算正常結束。
        if (signal.aborted) {
          finish();
          controller.close();
          return;
        }
        if (!settled) {
          controller.enqueue(encoder.encode(":\n\n"));
          return;
        }
        const result = settled;
        settled = undefined;
        try {
          if ("error" in result) throw result.error;
          if (!result.next.done) {
            controller.enqueue(await encode(result.next.value));
            return;
          }
        } catch (error) {
          // 等資料轉換時用戶端可能已經離線，這時候沒有人在等。
          if (!signal.aborted) logStreamError(request, error);
          finish();
          throw error;
        }
        finish();
        controller.close();
      },
      cancel() {
        wake();
        finish();
      },
    },
    // 用戶端讀了才向來源要資料，不堆在記憶體裡。
    { highWaterMark: 0 },
  );
}
