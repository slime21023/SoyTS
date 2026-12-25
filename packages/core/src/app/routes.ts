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
  /** Prefixes that this route may answer under without their guards, such as for a sign-in page. */
  bypasses?: readonly string[];
  /**
   * Responses by status code. A string is a description. A schema is the format of the JSON body,
   * or for 4xx and 5xx, the `extensions` of the HttpError.
   *
   * With a schema for a 2xx status, the handler has to return `reply()`, and the data is filtered
   * by the schema. For server-sent events, write `{ 200: events({ … }) }` and return its
   * `respond()`. Everything else is only for the OpenAPI document.
   */
  responses?: Responses;
  /** Leaves the route out of the OpenAPI document. */
  hidden?: boolean;
}

/** The schemas a route validates requests with. `stream` lists the accepted content types. */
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

/** A declared route, which is only data. `Needs` is what it needs outer groups to add to `c`. */
export interface Route<in Needs, P extends string = string> {
  readonly kind: "route";
  readonly method: string;
  readonly path: P;
  readonly steps: readonly AnyStep[];
  readonly handler: (c: never) => unknown;
  readonly options: RouteOptions;
  readonly schemas: RequestSchemas;
  /** Only for type checks. It doesn't exist at runtime. */
  readonly needs?: ((c: Needs) => void) | undefined;
}

/** A prefix, its steps, and the routes under it. */
export interface Group<in Needs> {
  readonly kind: "group";
  readonly prefix: string;
  readonly steps: readonly AnyStep[];
  readonly items: Items<never>;
  /** Only for type checks. It doesn't exist at runtime. */
  readonly needs?: ((c: Needs) => void) | undefined;
}

export type Item<Needs> = Route<Needs> | Group<Needs>;

/** An array, or an object with named routes. With an object, a test can pick out one route. */
export type Items<Needs> = readonly Item<Needs>[] | { readonly [name: string]: Item<Needs> };

/** The data that a guard adds. */
type Learned<A> =
  // biome-ignore lint/suspicious/noConfusingVoidType: void allows guards that return nothing
  [Exclude<Awaited<A>, undefined | void>] extends [never]
    ? unknown
    : // biome-ignore lint/suspicious/noConfusingVoidType: void allows guards that return nothing
      Exclude<Awaited<A>, undefined | void>;

/** An invalid guard is compared with a sentence, so that the compiler prints the reason. */
type Valid<A> = [Extract<Awaited<A>, Response | Error>] extends [never]
  ? [Learned<A>] extends [object]
    ? [Extract<keyof Learned<A>, Reserved>] extends [never]
      ? unknown
      : "A step can't replace fields that the framework provides"
    : unknown extends Learned<A>
      ? unknown
      : "A guard must return an object or nothing"
  : "To reject a request, throw an HttpError instead of returning a Response";

/** Header names always arrive in lowercase, so an uppercase name in a schema would never match. */
type LowercaseNames<S extends StandardSchemaV1> = string extends keyof InferInput<S>
  ? unknown
  : [Exclude<keyof InferInput<S>, Lowercase<string>>] extends [never]
    ? unknown
    : "Header names must be lowercase";

/**
 * An unfinished route. Steps run from left to right, and each one can read only what earlier ones
 * add. Every call returns a new object, so you can share an unfinished declaration.
 */
export interface RouteBuilder<C, Needs, P extends string, R = unknown> {
  /** Runs a guard, which adds data for later steps or throws to reject the request. */
  use<A>(guard: ((c: C) => A) & Valid<A>): RouteBuilder<C & Learned<A>, Needs, P, R>;
  /** Runs code before and after the steps and handler that follow. */
  // biome-ignore lint/suspicious/noConfusingVoidType: void allows wraps that add nothing
  wrap<Add extends object | void>(
    step: Wrap<C, Add>,
  ): RouteBuilder<C & (Add extends object ? Add : unknown), Needs, P, R>;
  /** Reads and validates a JSON body as `c.body`. The size limit is `maxBodyBytes`. */
  body<S extends StandardSchemaV1>(
    schema: S,
  ): RouteBuilder<C & { body: InferOutput<S> }, Needs, P, R>;
  /**
   * Reads and validates a form as `c.form`. Accepts multipart/form-data and
   * application/x-www-form-urlencoded. Fields are strings or Files, and a repeated name becomes an
   * array.
   *
   * The whole body stays in memory, up to `maxBodyBytes`. Can't be combined with `body` or
   * `stream`.
   */
  form<S extends StandardSchemaV1>(
    schema: S,
  ): RouteBuilder<C & { form: InferOutput<S> }, Needs, P, R>;
  /**
   * Checks the Content-Type and passes on the unread body as `c.stream`, for large files. Accepts
   * several types and patterns such as `image/*`. Can't be combined with `body` or `form`.
   */
  stream(
    ...types: readonly [string, ...string[]]
  ): RouteBuilder<C & { stream: ReadableStream<Uint8Array> }, Needs, P, R>;
  /** Validates the query string as `c.query`. A repeated name becomes an array. */
  query<S extends StandardSchemaV1>(
    schema: S,
  ): RouteBuilder<C & { query: InferOutput<S> }, Needs, P, R>;
  /** Validates path parameters as `c.pathParams`. `c.params` keeps the original strings. */
  pathParams<S extends StandardSchemaV1>(
    schema: S,
  ): RouteBuilder<C & { pathParams: InferOutput<S> }, Needs, P, R>;
  /**
   * Validates headers as `c.headers`. Write names in lowercase. Repeated headers are joined with
   * commas.
   */
  headers<S extends StandardSchemaV1>(
    schema: S & LowercaseNames<S>,
  ): RouteBuilder<C & { headers: InferOutput<S> }, Needs, P, R>;
  /**
   * Validates cookies as `c.cookies`. Values are URL-decoded. For a repeated name, the first one
   * counts.
   */
  cookies<S extends StandardSchemaV1>(
    schema: S,
  ): RouteBuilder<C & { cookies: InferOutput<S> }, Needs, P, R>;
  /** Adds the handler and completes the declaration. */
  handle(handler: Handler<C, R>): Route<Needs, P>;
}

type Verb<C> = <const P extends string, const R extends Responses = Record<never, never>>(
  path: P,
  options?: RouteOptions & { responses?: R },
) => RouteBuilder<C & { params: Params<P> }, C, P, R>;

export interface SocketOptions extends SocketLimits, Pick<RouteOptions, "bypasses"> {
  /** Time limit for the steps. It doesn't limit the connection. */
  timeoutMs?: number;
}

/**
 * An unfinished WebSocket route. Steps run before the connection opens, and an error rejects it.
 */
export interface SocketBuilder<C, Needs, P extends string> {
  /** Runs a guard, which adds data for later steps or throws to reject the connection. */
  use<A>(guard: ((c: C) => A) & Valid<A>): SocketBuilder<C & Learned<A>, Needs, P>;
  /** Validates the query string as `c.query`. A repeated name becomes an array. */
  query<S extends StandardSchemaV1>(
    schema: S,
  ): SocketBuilder<C & { query: InferOutput<S> }, Needs, P>;
  /** Validates path parameters as `c.pathParams`. `c.params` keeps the original strings. */
  pathParams<S extends StandardSchemaV1>(
    schema: S,
  ): SocketBuilder<C & { pathParams: InferOutput<S> }, Needs, P>;
  /**
   * Validates headers as `c.headers`. Write names in lowercase. Repeated headers are joined with
   * commas.
   */
  headers<S extends StandardSchemaV1>(
    schema: S & LowercaseNames<S>,
  ): SocketBuilder<C & { headers: InferOutput<S> }, Needs, P>;
  /**
   * Validates cookies as `c.cookies`. Values are URL-decoded. For a repeated name, the first one
   * counts.
   */
  cookies<S extends StandardSchemaV1>(
    schema: S,
  ): SocketBuilder<C & { cookies: InferOutput<S> }, Needs, P>;
  /**
   * Runs once connected, and closes the connection when it returns. `c.signal` aborts when the
   * client disconnects or the service shuts down.
   */
  handle(handler: (c: C & { socket: Socket }) => void | Promise<void>): Route<Needs, P>;
}

export interface Routes<C> {
  /** Declares a WebSocket route. It isn't listed in the OpenAPI document. */
  socket<const P extends string>(
    path: P,
    options?: SocketOptions,
  ): SocketBuilder<C & { params: Params<P> }, C, P>;
  get: Verb<C>;
  post: Verb<C>;
  put: Verb<C>;
  patch: Verb<C>;
  delete: Verb<C>;
  /** Declares a route for any other method. */
  on(method: string): Verb<C>;
  /**
   * Declares the steps for everything under a prefix. `/` means the whole site. A 404 or 405 under
   * the prefix goes through them too.
   *
   * If a route elsewhere can answer a path under the prefix without these guards, createApp throws
   * a GuardBypassError.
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
        `${draft.method} ${draft.path} can read the body only once. Declare only one of body, form, and stream`,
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
    if (!Array.isArray(origins))
      throw new TypeError('The origins of socket must be an array or "*"');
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
 * Returns the functions that declare routes. If the routes need data from an outer group, say so
 * with C: `routes<Context<Base, [typeof requireUser]>>()`.
 */
export function routes<C = Base>(): Routes<C> {
  return declarations as unknown as Routes<C>;
}
