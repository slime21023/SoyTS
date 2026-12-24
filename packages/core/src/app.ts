import { getClientAddress, setClientAddress } from "./client-address.ts";
import { HttpError, toProblemResponse } from "./errors.ts";
import {
  assertLimits,
  bodyTooLarge,
  defaultLimits,
  type Limits,
  limitRequest,
  until,
} from "./limits.ts";
import type { Logger } from "./logger.ts";
import { type AnyStep, type Guard, type Reserved, run, type Wrap } from "./pipeline.ts";
import { getRequestId } from "./request-id.ts";
import { withDefaultHeaders } from "./response-headers.ts";
import { type AuditedRoute, audit, auditScopes, type Zone } from "./router/audit.ts";
import { checkMethod, dispatch } from "./router/dispatch.ts";
import { createMatcher } from "./router/matcher.ts";
import { canonicalPath, pathOf } from "./router/path.ts";
import { type Params, parsePattern } from "./router/pattern.ts";
import { buildTries } from "./router/trie.ts";

/** app 對外的進入點，只使用 Web 標準的 Request 與 Response。 */
export interface App {
  fetch(request: Request): Response | Promise<Response>;
}

/** 每個步驟和 handler 都拿得到的資料。 */
export interface Base {
  request: Request;
  params: object;
  /** 用戶端離線或超過時限時中止。傳給 fetch 和資料庫查詢。 */
  signal: AbortSignal;
  /** 比對到的路由樣式，例如 `/users/:id`。統計時用它，不要用路徑。 */
  route: string | undefined;
  requestId: string;
  /** 直接連線到伺服器的位址，adapter 沒有提供時是 undefined。 */
  clientAddress: string | undefined;
}

/** 一個步驟交給後面的資料。 */
type Adds<S> = S extends { around(c: never, next: (add: infer A) => Promise<Response>): unknown }
  ? A extends object
    ? A
    : unknown
  : S extends (c: never) => infer Out
    ? // biome-ignore lint/suspicious/noConfusingVoidType: void 讓沒有回傳值的寫法可以通過
      [Exclude<Awaited<Out>, undefined | void>] extends [never]
      ? unknown
      : // biome-ignore lint/suspicious/noConfusingVoidType: void 讓沒有回傳值的寫法可以通過
        Exclude<Awaited<Out>, undefined | void>
    : unknown;

/**
 * 經過步驟 S 之後的 c。拆檔的模組用它宣告自己需要什麼：
 * `Scope<Context<Base, [typeof requireUser]>>`。
 */
export type Context<C, S extends readonly unknown[]> = S extends readonly [infer H, ...infer T]
  ? Context<C & Adds<H>, T>
  : C;

/** 每個步驟只能讀前面步驟提供的資料。 */
type Checked<C, S extends readonly unknown[]> = number extends S["length"]
  ? // TypeScript 還在推導時，S 的元素是 unknown。
    unknown extends S[number]
    ? unknown
    : readonly AnyStep[]
  : Readonly<InOrder<C, S>>;
type InOrder<C, S extends readonly unknown[]> = S extends readonly [infer H, ...infer T]
  ? [Allowed<C, H>, ...InOrder<C & Adds<H>, T>]
  : [];
type Allowed<C, H> = H extends { around(c: infer Needs, next: never): unknown }
  ? C extends Needs
    ? H
    : Wrap<C, never>
  : H extends (c: never) => infer Out
    ? [Extract<Awaited<Out>, Response | Error>] extends [never]
      ? H extends Guard<C>
        ? [Extract<keyof Adds<H>, Reserved>] extends [never]
          ? H
          : "步驟不可覆蓋框架提供的欄位"
        : Explain<C, H>
      : "要拒絕請求請丟出 HttpError，不要回傳 Response"
    : Guard<C>;

/** 說出缺了什麼，否則編譯器只會印出一長串不相容的函式型別。 */
type Explain<C, H> = H extends (c: infer Need) => unknown
  ? [Exclude<keyof Need, keyof C>] extends [never]
    ? Need extends { params: infer P }
      ? C extends { params: infer Q }
        ? [Exclude<keyof P, keyof Q>] extends [never]
          ? Guard<C>
          : `這條路徑沒有參數 :${Extract<Exclude<keyof P, keyof Q>, string>}`
        : Guard<C>
      : Guard<C>
    : `前面的步驟沒有提供 c.${Extract<Exclude<keyof Need, keyof C>, string>}，檢查步驟的順序`
  : Guard<C>;

export interface RouteOptions extends Partial<Limits> {
  /** 允許這條路由在不具備其 guard 的情況下回應的前綴，例如登入頁。 */
  bypasses?: readonly string[];
}

export type Handler<C, P extends string> = (
  c: C & { params: Params<P> },
) => Response | Promise<Response>;

/** 註冊一條路由，path 和 handler 之間可以列出只屬於它的步驟。 */
export interface Verb<C> {
  <const P extends string>(path: P, handler: Handler<C, P>, options?: RouteOptions): void;
  <const P extends string, const S extends readonly unknown[]>(
    path: P,
    steps: S & Checked<C & { params: Params<P> }, S>,
    handler: Handler<Context<C & { params: Params<P> }, S>, P>,
    options?: RouteOptions,
  ): void;
}

export interface Scope<C> {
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
  scope<const P extends string, const S extends readonly unknown[]>(
    prefix: P,
    steps: S & Checked<C & { params: Params<P> }, S>,
    build: (scope: Scope<Context<C & { params: Params<P> }, S>>) => void,
  ): void;
}

export interface AppOptions extends Partial<Limits> {
  logger?: Logger;
}

interface Endpoint {
  steps: readonly AnyStep[];
  handler: (c: never) => Response | Promise<Response>;
  route?: string;
  limits: Partial<Limits>;
}

/** "/" 代表前綴本身，"" 是整個網站的前綴。 */
function join(prefix: string, path: string): string {
  if (path[0] !== "/") throw new SyntaxError(`"${path}" 必須以 "/" 開頭`);
  return path === "/" ? prefix : prefix + path;
}

const guardsOf = (steps: readonly AnyStep[]) => steps.filter((step) => typeof step === "function");

/** scope 底下剩餘的路徑。步驟看到的參數不包含它。 */
const rest = "$rest";

/** 前綴本身和它底下的一切。 */
const region = (prefix: string) => (prefix ? [prefix, `${prefix}/*${rest}`] : [`/*${rest}`]);

export function createApp(
  build: (app: Scope<Base>) => void,
  {
    logger = console,
    maxBodyBytes = defaultLimits.maxBodyBytes,
    timeoutMs = defaultLimits.timeoutMs,
  }: AppOptions = {},
): App {
  const defaults: Limits = { maxBodyBytes, timeoutMs };
  assertLimits(defaults);

  const routes: { method: string; path: string; endpoint: Endpoint }[] = [];
  const audited: AuditedRoute[] = [];
  const scopes: (Zone & { steps: readonly AnyStep[] })[] = [];

  // 型別檢查在 Scope 的宣告上完成，這裡只負責收集。
  const open = (prefix: string, inherited: readonly AnyStep[]): Scope<Base> => {
    const on = (method: string) => {
      checkMethod(method);
      return (local: string, ...args: unknown[]) => {
        const own = (Array.isArray(args[0]) ? args.shift() : []) as AnyStep[];
        const [handler, options = {}] = args as [Endpoint["handler"], RouteOptions?];
        const { bypasses = [], ...limits } = options;
        const path = join(prefix, local) || "/";
        const steps = [...inherited, ...own];
        assertLimits({ ...defaults, ...limits });
        routes.push({ method, path, endpoint: { steps, handler, route: path, limits } });
        audited.push({
          label: `${method} ${path}`,
          pattern: parsePattern(path),
          guards: guardsOf(steps),
          bypasses,
        });
      };
    };
    const scope = (
      local: string,
      added: readonly AnyStep[],
      inner: (s: Scope<Base>) => void,
    ): void => {
      const path = join(prefix, local);
      const { segs, wild } = path ? parsePattern(path) : { segs: [], wild: false };
      if (wild || path.endsWith("/")) throw new SyntaxError(`scope 前綴 "${path}" 不合法`);
      if (scopes.some((s) => JSON.stringify(s.prefix) === JSON.stringify(segs))) {
        throw new SyntaxError(`前綴 "${path || "/"}" 被宣告了兩次`);
      }
      const steps = [...inherited, ...added];
      scopes.push({ label: path || "/", prefix: segs, guards: guardsOf(steps), steps });
      inner(open(path, steps));
    };
    return {
      on,
      get: on("GET"),
      post: on("POST"),
      put: on("PUT"),
      patch: on("PATCH"),
      delete: on("DELETE"),
      scope,
    } as unknown as Scope<Base>;
  };

  build(open("", []));

  const match = createMatcher(
    buildTries(routes),
    routes.map((item) => item.endpoint),
  );
  const methods = [...new Set(routes.map((item) => item.method))];
  audit(audited, scopes);

  const regions = scopes.flatMap(({ label, guards, steps }) =>
    region(label === "/" ? "" : label).map((path) => ({ label, guards, steps, path })),
  );
  auditScopes(regions.map((item) => ({ ...item, pattern: parsePattern(item.path) })));
  const findScope = createMatcher(
    buildTries(regions.map(({ path }) => ({ method: "", path }))),
    regions.map((item) => item.steps),
  );
  const siteSteps = scopes.find((s) => s.prefix.length === 0)?.steps ?? [];

  /** 決定由哪些步驟和 handler 回應，沒有路由符合時也一樣。 */
  function resolve(
    method: string,
    path: string | undefined,
  ): { endpoint: Endpoint; params: Record<string, string> } {
    const reject = (steps: readonly AnyStep[], error: HttpError): Endpoint => ({
      steps,
      limits: {},
      handler: () => {
        throw error;
      },
    });
    if (path === undefined) {
      const error = new HttpError(400, { detail: "網址路徑的寫法不合法" });
      return { endpoint: reject(siteSteps, error), params: {} };
    }
    const found = dispatch(match, methods, method, path);
    if (found.kind === "handle") {
      return { endpoint: found.match.handler, params: found.match.params };
    }

    const scope = findScope("", path);
    const { [rest]: _, ...params } = scope?.params ?? {};
    const steps = scope?.handler ?? [];
    if (found.kind === "notFound") return { endpoint: reject(steps, new HttpError(404)), params };

    const headers = { allow: found.allow.join(", ") };
    const endpoint: Endpoint =
      found.kind === "describe"
        ? { steps, limits: {}, handler: () => new Response(null, { status: 204, headers }) }
        : reject(steps, new HttpError(405, { headers }));
    return { endpoint, params };
  }

  return {
    async fetch(original) {
      const path = canonicalPath(pathOf(original.url));
      // 比對要在建立 request 之前，才知道套用哪一組限制。
      const { endpoint, params } = resolve(original.method, path);
      const limits = { ...defaults, ...endpoint.limits };
      const { request, deadline, clear } = limitRequest(original, limits);
      const clientAddress = getClientAddress(original);
      if (clientAddress !== undefined) setClientAddress(request, clientAddress);

      const c = {
        request,
        params,
        signal: request.signal,
        route: endpoint.route,
        requestId: getRequestId(request),
        clientAddress,
      };
      // 宣告的長度已經超過就不必等 handler 去讀。
      const precheck = () => {
        if (Number(request.headers.get("content-length") ?? 0) > limits.maxBodyBytes) {
          throw bodyTooLarge(limits.maxBodyBytes);
        }
      };

      let response: Response;
      try {
        const chain = { steps: endpoint.steps, handler: endpoint.handler, precheck, deadline };
        // wrap 自己卡住時由這一層回應。
        response = await until(() => run(chain, c), deadline, { yieldFirst: true });
        if (!(response instanceof Response)) throw new TypeError("handler 必須回傳 Response");
      } catch (error) {
        response = toProblemResponse(error);
        // 4xx 是用戶端的問題，不寫 log。
        if (response.status >= 500) {
          // 不記完整網址，query string 常帶 token。
          logger.error("請求處理失敗", {
            error,
            requestId: c.requestId,
            method: request.method,
            path: path ?? "(不合法)",
          });
        }
      } finally {
        clear();
      }
      response = withDefaultHeaders(request, response);
      if (request.method !== "HEAD") return response;
      // HEAD 沒有 body，串流要取消，否則來源不會停。
      response.body?.cancel().catch(() => {});
      return new Response(null, response);
    },
  };
}
