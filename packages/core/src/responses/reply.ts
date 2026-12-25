import { ValidationError } from "../request/errors.ts";
import type { InferInput, StandardSchemaV1 } from "../steps/standard-schema.ts";
import { validate } from "../steps/validation.ts";
import { type EventSchemas, EventStream } from "./events.ts";

export type Responses = Readonly<Record<number, StandardSchemaV1 | EventSchemas | string>>;

/** handler 的結果，還沒過濾。送出前會依 responses 宣告的 schema 驗證，只留下宣告過的欄位。 */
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

/** 以 JSON 回應。路由必須在 responses 替這個狀態碼宣告 schema。 */
export function reply<const S extends number, T>(
  status: S,
  data: T,
  { headers }: { headers?: HeadersInit } = {},
): Reply<S, T> {
  return new Reply(status, data, headers);
}

/** 展開過的物件，TypeScript 會把數字的 key 記成字串，所以一律先轉成字串再比對。 */
type Code<K> = K extends string | number ? `${K}` : never;

/** 有 2xx schema 的狀態碼，各自對應一種 reply()。 */
type Described<R> = {
  [K in keyof R]: Code<K> extends `2${string}`
    ? R[K] extends StandardSchemaV1
      ? Code<K> extends `${infer S extends number}`
        ? Reply<S, InferInput<R[K]>>
        : never
      : never
    : never;
}[keyof R];

/** 宣告成 events() 的狀態碼，handler 要回傳它的 respond()。 */
type Streamed<R> = {
  [K in keyof R]: R[K] extends EventSchemas ? EventStream<R[K]["schemas"]> : never;
}[keyof R];

/** 有只寫說明的 2xx、3xx 時，handler 可以自己產生 Response，例如檔案、204 與 304。 */
type Plain<R> = {
  [K in keyof R]: Code<K> extends `2${string}` | `3${string}`
    ? R[K] extends string
      ? Response
      : never
    : never;
}[keyof R];

/** handler 可以回傳什麼，由 responses 決定。 */
export type Result<R> = [Described<R> | Streamed<R>] extends [never]
  ? Response
  : Described<R> | Streamed<R> | Plain<R>;

/**
 * 讓 handler 的結果經過 responses 過濾。在外層的 wrap 之前執行，不符合時交易才會 rollback。
 * 沒有宣告 2xx schema 的路由直接用原本的 handler，不增加成本。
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
      if (status !== 200) throw new TypeError(`${label} 的事件串流只能宣告在 200，不是 ${key}`);
      streamed = declared;
      continue;
    }
    if (typeof declared === "string" || status < 200 || status > 299) continue;
    if (status === 204 || status === 205) {
      throw new TypeError(`${label} 的 ${status} 沒有 body，只能寫說明`);
    }
    schemas.set(status, declared);
  }
  if (schemas.size === 0 && !streamed) return handler as (c: never) => Response | Promise<Response>;

  return async (c) => {
    const result = await handler(c);
    // 型別已經擋住下面兩種錯誤。這裡防止用 as 或 any 繞過，把沒過濾的資料送出去。
    if (result instanceof Response) {
      if (result instanceof EventStream && result.schemas === streamed?.schemas) return result;
      if (typeof responses[result.status] === "string") return result;
      throw new TypeError(
        `回應 ${result.status} 沒有經過過濾，要用 reply() 或 events 的 respond()`,
      );
    }
    if (!(result instanceof Reply)) throw new TypeError("handler 要回傳 reply() 的結果");
    const { status, data, headers } = result;
    const schema = schemas.get(status);
    if (!schema) throw new TypeError(`回應 ${status} 沒有在 responses 宣告 schema`);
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
    // ValidationError 會變成 422，把伺服器的錯誤說成用戶端的。
    throw new Error(`回應 ${status} 不符合 responses。${error.message}`);
  }
}
