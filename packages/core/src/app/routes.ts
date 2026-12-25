import type { Base, Checked, Context } from "../request/context.ts";
import type { Limits } from "../request/limits.ts";
import type { AnyStep, Reserved, Wrap } from "../request/pipeline.ts";
import type { Responses, Result } from "../responses/reply.ts";
import {
  assertSocketLimits,
  checkHandshake,
  type Socket,
  type SocketLimits,
  SocketResponse,
} from "../responses/socket.ts";
import type { Params } from "../router/pattern.ts";
import { assertOrigin } from "../steps/cors.ts";
import type { InferInput, InferOutput, StandardSchemaV1 } from "../steps/standard-schema.ts";
import { body, cookies, form, headers, pathParams, query, stream } from "../steps/validation.ts";

export interface RouteOptions extends Partial<Limits> {
  /** 允許這條路由在不具備其 guard 的情況下回應的前綴，例如登入頁。 */
  bypasses?: readonly string[];
  /**
   * 各狀態碼的回應。字串是說明；schema 是 JSON body 的格式，4xx 與 5xx 則是 HttpError 的 extensions。
   * 有 2xx schema 時 handler 要回傳 reply()，送出前依 schema 過濾。其他的只用來產生 OpenAPI 文件。
   * SSE 寫 `{ 200: events({ … }) }`，handler 要回傳它的 respond()。
   */
  responses?: Responses;
  /** 不列入 OpenAPI 文件。 */
  hidden?: boolean;
}

/** 路由用來驗證請求的 schema。stream 是接受的 Content-Type。 */
export interface RequestSchemas {
  readonly body?: StandardSchemaV1;
  readonly form?: StandardSchemaV1;
  readonly stream?: readonly string[];
  readonly query?: StandardSchemaV1;
  readonly pathParams?: StandardSchemaV1;
  readonly headers?: StandardSchemaV1;
  readonly cookies?: StandardSchemaV1;
}

export type Handler<C, R = unknown> = (c: C) => Result<R> | Promise<Result<R>>;

/** 一條宣告好的路由，只是資料。Needs 是它需要外層提供的 c。 */
export interface Route<in Needs, P extends string = string> {
  readonly kind: "route";
  readonly method: string;
  readonly path: P;
  readonly steps: readonly AnyStep[];
  readonly handler: (c: never) => unknown;
  readonly options: RouteOptions;
  readonly schemas: RequestSchemas;
  /** 只給型別檢查用，執行時不存在。 */
  readonly needs?: ((c: Needs) => void) | undefined;
}

/** 一個前綴、它的步驟和底下的路由。 */
export interface Group<in Needs> {
  readonly kind: "group";
  readonly prefix: string;
  readonly steps: readonly AnyStep[];
  readonly items: Items<never>;
  /** 只給型別檢查用，執行時不存在。 */
  readonly needs?: ((c: Needs) => void) | undefined;
}

export type Item<Needs> = Route<Needs> | Group<Needs>;

/** 陣列，或有名字的物件。用物件時，測試可以直接取出某一條路由。 */
export type Items<Needs> = readonly Item<Needs>[] | { readonly [name: string]: Item<Needs> };

/** guard 交出的資料。 */
type Learned<A> =
  // biome-ignore lint/suspicious/noConfusingVoidType: void 讓沒有回傳值的寫法可以通過
  [Exclude<Awaited<A>, undefined | void>] extends [never]
    ? unknown
    : // biome-ignore lint/suspicious/noConfusingVoidType: void 讓沒有回傳值的寫法可以通過
      Exclude<Awaited<A>, undefined | void>;

/** 不合規定的 guard 會對上一句說明，編譯器印得出原因。 */
type Valid<A> = [Extract<Awaited<A>, Response | Error>] extends [never]
  ? [Learned<A>] extends [object]
    ? [Extract<keyof Learned<A>, Reserved>] extends [never]
      ? unknown
      : "步驟不可覆蓋框架提供的欄位"
    : unknown extends Learned<A>
      ? unknown
      : "guard 只能回傳物件，或不回傳"
  : "要拒絕請求請丟出 HttpError，不要回傳 Response";

/** header 的名稱收到時一律是小寫，schema 寫大寫永遠比對不到。 */
type LowercaseNames<S extends StandardSchemaV1> = string extends keyof InferInput<S>
  ? unknown
  : [Exclude<keyof InferInput<S>, Lowercase<string>>] extends [never]
    ? unknown
    : "header 的名稱要用小寫";

/**
 * 還沒寫完的路由。步驟由左到右執行，每一步只能讀前面提供的資料。
 * 每次呼叫都回傳新的物件，所以寫到一半的宣告可以共用。
 */
export interface RouteBuilder<C, Needs, P extends string, R = unknown> {
  /** 決定請求能不能繼續，或提供資料給後面。 */
  use<A>(guard: ((c: C) => A) & Valid<A>): RouteBuilder<C & Learned<A>, Needs, P, R>;
  /** 包住後面的步驟和 handler。 */
  // biome-ignore lint/suspicious/noConfusingVoidType: void 讓沒有交出資料的 wrap 可以通過
  wrap<Add extends object | void>(
    step: Wrap<C, Add>,
  ): RouteBuilder<C & (Add extends object ? Add : unknown), Needs, P, R>;
  /** 讀取並驗證 JSON body，加進 c.body。大小上限由 maxBodyBytes 決定。 */
  body<S extends StandardSchemaV1>(
    schema: S,
  ): RouteBuilder<C & { body: InferOutput<S> }, Needs, P, R>;
  /**
   * 讀取並驗證表單，加進 c.form。接受 multipart/form-data 和 application/x-www-form-urlencoded。
   * 欄位是字串或 File，重複出現的名稱會是陣列。
   * 整個 body 會留在記憶體裡，大小上限由 maxBodyBytes 決定。不能和 body、stream 一起使用。
   */
  form<S extends StandardSchemaV1>(
    schema: S,
  ): RouteBuilder<C & { form: InferOutput<S> }, Needs, P, R>;
  /**
   * 檢查 Content-Type，把還沒讀取的 body 加進 c.stream，用來接收大檔案。
   * 可以寫多種，也可以用 `image/*`。不能和 body、form 一起使用。
   */
  stream(
    ...types: readonly [string, ...string[]]
  ): RouteBuilder<C & { stream: ReadableStream<Uint8Array> }, Needs, P, R>;
  /** 驗證 query string，加進 c.query。重複出現的名稱會是陣列。 */
  query<S extends StandardSchemaV1>(
    schema: S,
  ): RouteBuilder<C & { query: InferOutput<S> }, Needs, P, R>;
  /** 驗證路徑參數，加進 c.pathParams。c.params 仍是原本的字串。 */
  pathParams<S extends StandardSchemaV1>(
    schema: S,
  ): RouteBuilder<C & { pathParams: InferOutput<S> }, Needs, P, R>;
  /** 驗證 header，加進 c.headers。schema 的名稱要用小寫，重複出現的值會以逗號合併。 */
  headers<S extends StandardSchemaV1>(
    schema: S & LowercaseNames<S>,
  ): RouteBuilder<C & { headers: InferOutput<S> }, Needs, P, R>;
  /** 驗證 cookie，加進 c.cookies。值會先做 URL 解碼，重複出現的名稱取第一個。 */
  cookies<S extends StandardSchemaV1>(
    schema: S,
  ): RouteBuilder<C & { cookies: InferOutput<S> }, Needs, P, R>;
  /** 寫上 handler，完成宣告。 */
  handle(handler: Handler<C, R>): Route<Needs, P>;
}

type Verb<C> = <const P extends string, const R extends Responses = Record<never, never>>(
  path: P,
  options?: RouteOptions & { responses?: R },
) => RouteBuilder<C & { params: Params<P> }, C, P, R>;

export interface SocketOptions extends SocketLimits, Pick<RouteOptions, "bypasses"> {
  /** 步驟要在這段時間內完成。不限制連線的時間。 */
  timeoutMs?: number;
}

/** 還沒寫完的 WebSocket 路由。步驟在建立連線之前執行，丟出錯誤就不會連線。 */
export interface SocketBuilder<C, Needs, P extends string> {
  /** 決定能不能連線，或提供資料給後面。 */
  use<A>(guard: ((c: C) => A) & Valid<A>): SocketBuilder<C & Learned<A>, Needs, P>;
  /** 驗證 query string，加進 c.query。 */
  query<S extends StandardSchemaV1>(
    schema: S,
  ): SocketBuilder<C & { query: InferOutput<S> }, Needs, P>;
  /** 驗證路徑參數，加進 c.pathParams。 */
  pathParams<S extends StandardSchemaV1>(
    schema: S,
  ): SocketBuilder<C & { pathParams: InferOutput<S> }, Needs, P>;
  /** 驗證 header，加進 c.headers。schema 的名稱要用小寫，重複出現的值會以逗號合併。 */
  headers<S extends StandardSchemaV1>(
    schema: S & LowercaseNames<S>,
  ): SocketBuilder<C & { headers: InferOutput<S> }, Needs, P>;
  /** 驗證 cookie，加進 c.cookies。值會先做 URL 解碼，重複出現的名稱取第一個。 */
  cookies<S extends StandardSchemaV1>(
    schema: S,
  ): SocketBuilder<C & { cookies: InferOutput<S> }, Needs, P>;
  /** 建立連線後執行，結束時關閉連線。連線中斷或服務關閉時 c.signal 會中止。 */
  handle(handler: (c: C & { socket: Socket }) => void | Promise<void>): Route<Needs, P>;
}

export interface Routes<C> {
  /** WebSocket 路由。不列入 OpenAPI 文件。 */
  socket<const P extends string>(
    path: P,
    options?: SocketOptions,
  ): SocketBuilder<C & { params: Params<P> }, C, P>;
  get: Verb<C>;
  post: Verb<C>;
  put: Verb<C>;
  patch: Verb<C>;
  delete: Verb<C>;
  /** 其他方法。 */
  on(method: string): Verb<C>;
  /**
   * 宣告一個前綴：任何可能回應它底下路徑的路由，都必須具備這些 guard，否則建立 app 時報錯。
   * 前綴底下的 404 與 405 也會經過這些步驟。`/` 代表整個網站。
   */
  group<const P extends string, const S extends readonly unknown[]>(
    prefix: P,
    steps: S & Checked<C & { params: Params<P> }, S>,
    items: Items<Context<C & { params: Params<P> }, S>>,
  ): Group<C>;
}

type Draft = Omit<Route<never>, "handler">;

function builder(draft: Draft): RouteBuilder<object, never, string> {
  const add = (step: AnyStep, schemas?: RequestSchemas) =>
    builder({
      ...draft,
      steps: [...draft.steps, step],
      schemas: { ...draft.schemas, ...schemas },
    });
  const addBody = (step: AnyStep, schemas: RequestSchemas) => {
    if (draft.schemas.body || draft.schemas.form || draft.schemas.stream) {
      throw new TypeError(
        `${draft.method} ${draft.path} 的 body 只能讀一次，只能宣告一個 body、form 或 stream`,
      );
    }
    return add(step, schemas);
  };
  return {
    use: (step: AnyStep) => add(step),
    wrap: (step: AnyStep) => add(step),
    body: (schema: StandardSchemaV1) => addBody(body(schema), { body: schema }),
    form: (schema: StandardSchemaV1) => addBody(form(schema), { form: schema }),
    stream: (...types: string[]) => addBody(stream(types), { stream: types }),
    query: (schema: StandardSchemaV1) => add(query(schema), { query: schema }),
    pathParams: (schema: StandardSchemaV1) => add(pathParams(schema), { pathParams: schema }),
    headers: (schema: StandardSchemaV1) => add(headers(schema), { headers: schema }),
    cookies: (schema: StandardSchemaV1) => add(cookies(schema), { cookies: schema }),
    handle: (handler: Handler<never>) => ({ ...draft, handler }),
  } as unknown as RouteBuilder<object, never, string>;
}

const on =
  (method: string) =>
  (path: string, options: RouteOptions = {}) =>
    builder({ kind: "route", method, path, steps: [], options, schemas: {} });

function socket(
  path: string,
  { origins = [], maxMessageBytes = 1024 * 1024, ...options }: SocketOptions = {},
): SocketBuilder<object, never, string> {
  if (origins !== "*") {
    if (!Array.isArray(origins)) throw new TypeError('socket 的 origins 要是陣列或 "*"');
    for (const origin of origins) assertOrigin(origin, "socket");
  }
  assertSocketLimits({ maxMessageBytes });
  const wrapped = (route: RouteBuilder<object, never, string>) =>
    ({
      use: (step: never) => wrapped(route.use(step)),
      query: (schema: StandardSchemaV1) => wrapped(route.query(schema)),
      pathParams: (schema: StandardSchemaV1) => wrapped(route.pathParams(schema)),
      headers: (schema: StandardSchemaV1) => wrapped(route.headers(schema)),
      cookies: (schema: StandardSchemaV1) => wrapped(route.cookies(schema)),
      handle: (handler: (c: object) => unknown) =>
        route.handle((c) => {
          checkHandshake((c as Base).request, origins);
          return new SocketResponse({
            handler: (connection) => handler({ ...c, socket: connection }),
            maxMessageBytes,
          });
        }),
    }) as unknown as SocketBuilder<object, never, string>;
  return wrapped(on("GET")(path, { ...options, hidden: true }));
}

const declarations = {
  socket,
  get: on("GET"),
  post: on("POST"),
  put: on("PUT"),
  patch: on("PATCH"),
  delete: on("DELETE"),
  on,
  group: (prefix: string, steps: readonly AnyStep[], items: Items<never>) => ({
    kind: "group",
    prefix,
    steps,
    items,
  }),
};

/**
 * 取得宣告路由的函式。路由需要外層 group 提供資料時，用 C 寫出來：
 * `routes<Context<Base, [typeof requireUser]>>()`。
 */
export function routes<C = Base>(): Routes<C> {
  return declarations as unknown as Routes<C>;
}
