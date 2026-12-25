import type { Base } from "../request/context.ts";
import { abortOnShutdown, logStreamError } from "../request/exchange.ts";
import type { InferInput, StandardSchemaV1 } from "../steps/standard-schema.ts";
import { validate } from "../steps/validation.ts";

type Schemas = Readonly<Record<string, StandardSchemaV1>>;

type EventFrom<S extends Schemas> = {
  [K in keyof S & string]: { event: K; data: InferInput<S[K]>; id?: string };
}[keyof S & string];

/**
 * An event that can be sent: `EventOf<typeof OrderEvents>`. With `id`, a client can continue after
 * it reconnects.
 */
export type EventOf<E extends { readonly schemas: Schemas }> = EventFrom<E["schemas"]>;

/** The part that generating a document needs. */
export interface EventSchemas {
  readonly schemas: Schemas;
}

/**
 * The result of respond(). createApp uses it to confirm that the content is filtered by its
 * schemas.
 */
export class EventStream<out S extends Schemas = Schemas> extends Response {
  readonly schemas: S;

  constructor(schemas: S, body: ReadableStream<Uint8Array>) {
    super(body, {
      headers: {
        "content-type": "text/event-stream",
        "cache-control": "no-store",
        // nginx buffers responses by default.
        "x-accel-buffering": "no",
      },
    });
    this.schemas = schemas;
  }
}

/** A declared set of events. Use it in `responses` and to respond. */
export interface Events<S extends Schemas = Schemas> extends EventSchemas {
  readonly schemas: S;
  /**
   * Responds with server-sent events. Each event is validated and filtered by its schema, and
   * invalid data cuts the connection.
   *
   * `c.signal` aborts when the client disconnects or the service shuts down. The source has to use
   * it while it waits for data, or it never stops.
   */
  respond(
    c: Pick<Base, "request" | "signal">,
    source: () => AsyncIterable<EventFrom<S>>,
  ): EventStream<S>;
}

export interface EventsOptions {
  /**
   * How often to send a comment while there are no events, so that proxies don't cut a quiet
   * connection. Defaults to 15 seconds.
   */
  heartbeatMs?: number;
}

const encoder = new TextEncoder();
// A line break would let the data add fake fields, and clients ignore an id that contains NUL.
const unsafe = /[\r\n\0]/;

/**
 * Declares the events a route can send. Each key is the name of an event, and each value is the
 * schema of its data.
 */
export function events<const S extends Schemas>(
  schemas: S,
  { heartbeatMs = 15_000 }: EventsOptions = {},
): Events<S> {
  for (const name of Object.keys(schemas)) {
    if (name === "" || unsafe.test(name)) throw new TypeError(`Invalid event name: ${name}`);
  }
  if (!(heartbeatMs > 0 && heartbeatMs < 2 ** 31)) {
    throw new RangeError(`Invalid heartbeatMs: ${heartbeatMs}`);
  }

  async function encode({ event, data, id }: EventFrom<S>): Promise<Uint8Array> {
    const schema = Object.hasOwn(schemas, event) ? schemas[event] : undefined;
    if (!schema) throw new TypeError(`The event ${event} isn't declared`);
    if (id !== undefined && unsafe.test(id))
      throw new TypeError("An event id can't contain line breaks or NUL");
    const json = JSON.stringify(await validate(schema, data));
    if (json === undefined)
      throw new TypeError(`The data of the event ${event} can't be converted to JSON`);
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
  // Not Promise.race, because a long connection would keep adding waiters to the same promise.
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
    // While the source waits for data, return() finishes only when it wakes up, so don't wait for
    // it.
    Promise.resolve(iterator?.return?.()).catch(() => {});
  };

  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        // Nobody reads the body of a HEAD request, so the source never starts.
        if (!iterator) {
          signal.addEventListener("abort", onAbort);
          forget = abortOnShutdown(request);
          iterator = source()[Symbol.asyncIterator]();
          // Send a comment right away. Otherwise, the headers might wait for the first event.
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
        // An abort can also make the source throw. That counts as a normal end.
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
          // The client might have disconnected during validation, and then nobody is waiting.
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
    // Ask the source for data only when the client reads, so that it doesn't pile up in memory.
    { highWaterMark: 0 },
  );
}
