import { ValidationError } from "../request/errors.ts";
import type { InferInput, StandardSchemaV1 } from "../steps/standard-schema.ts";
import { validate } from "../steps/validation.ts";
import { type EventSchemas, EventStream } from "./events.ts";

export type Responses = Readonly<Record<number, StandardSchemaV1 | EventSchemas | string>>;

/**
 * The result of a handler before filtering. It's validated by the schema in `responses`, and only
 * declared fields are sent.
 */
export class Reply<out S extends number, out T> {
  readonly status: S;
  readonly data: T;
  readonly headers: HeadersInit | undefined;

  constructor(status: S, data: T, headers?: HeadersInit) {
    this.status = status;
    this.data = data;
    this.headers = headers;
  }
}

/** Responds with JSON. The route has to declare a schema for the status in `responses`. */
export function reply<const S extends number, T>(
  status: S,
  data: T,
  { headers }: { headers?: HeadersInit } = {},
): Reply<S, T> {
  return new Reply(status, data, headers);
}

/**
 * In a spread object, TypeScript turns number keys into strings, so compare all of them as strings.
 */
type Code<K> = K extends string | number ? `${K}` : never;

/** One kind of reply() for each 2xx status with a schema. */
type Described<R> = {
  [K in keyof R]: Code<K> extends `2${string}`
    ? R[K] extends StandardSchemaV1
      ? Code<K> extends `${infer S extends number}`
        ? Reply<S, InferInput<R[K]>>
        : never
      : never
    : never;
}[keyof R];

/** For a status declared with events(), the handler returns its respond(). */
type Streamed<R> = {
  [K in keyof R]: R[K] extends EventSchemas ? EventStream<R[K]["schemas"]> : never;
}[keyof R];

/**
 * If a 2xx or 3xx status has only a description, the handler can create the Response itself, such
 * as for a file, 204, or 304.
 */
type Plain<R> = {
  [K in keyof R]: Code<K> extends `2${string}` | `3${string}`
    ? R[K] extends string
      ? Response
      : never
    : never;
}[keyof R];

/** What a handler can return, depending on `responses`. */
export type Result<R> = [Described<R> | Streamed<R>] extends [never]
  ? Response
  : Described<R> | Streamed<R> | Plain<R>;

/**
 * Filters the result of a handler by `responses`. It runs inside the outer wraps, so that a
 * transaction rolls back if the data doesn't match. Routes without a 2xx schema keep their handler
 * and cost nothing extra.
 */
export function filterReply(
  label: string,
  handler: (c: never) => unknown,
  responses: Responses = {},
): (c: never) => Response | Promise<Response> {
  const schemas = new Map<number, StandardSchemaV1>();
  let streamed: EventSchemas | undefined;
  for (const [key, declared] of Object.entries(responses)) {
    const status = Number(key);
    if (typeof declared !== "string" && !("~standard" in declared)) {
      if (status !== 200)
        throw new TypeError(`${label} can declare an event stream only for 200, not ${key}`);
      streamed = declared;
      continue;
    }
    if (typeof declared === "string" || status < 200 || status > 299) continue;
    if (status === 204 || status === 205) {
      throw new TypeError(`${label}: ${status} has no body, so it can have only a description`);
    }
    schemas.set(status, declared);
  }
  if (schemas.size === 0 && !streamed) return handler as (c: never) => Response | Promise<Response>;

  return async (c) => {
    const result = await handler(c);
    // The types already prevent the next two mistakes. This stops unfiltered data that got past
    // them with `as` or `any`.
    if (result instanceof Response) {
      if (result instanceof EventStream && result.schemas === streamed?.schemas) return result;
      if (typeof responses[result.status] === "string") return result;
      throw new TypeError(
        `The ${result.status} response wasn't filtered. Use reply() or the respond() of events`,
      );
    }
    if (!(result instanceof Reply))
      throw new TypeError("The handler must return the result of reply()");
    const { status, data, headers } = result;
    const schema = schemas.get(status);
    if (!schema) throw new TypeError(`responses has no schema for the status ${status}`);
    return Response.json(await filter(schema, status, data), {
      status,
      ...(headers && { headers }),
    });
  };
}

async function filter(schema: StandardSchemaV1, status: number, data: unknown): Promise<unknown> {
  try {
    return await validate(schema, data);
  } catch (error) {
    if (!(error instanceof ValidationError)) throw error;
    // A ValidationError would become a 422 and blame the client for the server's mistake.
    throw new Error(`The ${status} response doesn't match responses. ${error.message}`);
  }
}
