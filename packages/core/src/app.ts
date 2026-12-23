import { addRoute, compareRoutes, createRouter, findRoute, type InferRouteParams } from "rou3";
import { HttpError, toProblemResponse } from "./errors.ts";
import type { Logger } from "./logger.ts";
import { type AnyMiddleware, type Context, type Middleware, runMiddleware } from "./middleware.ts";
import { getRequestId, withRequestId } from "./request-id.ts";
import { matchedRoutes } from "./request-log.ts";

/** app 對外的進入點，只使用 Web 標準的 Request 與 Response。 */
export interface App {
  fetch(request: Request): Response | Promise<Response>;
}

export type Method = "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE" | "OPTIONS";

export type Params = Record<string, string | undefined>;

export type Handler<P = Params, C = object> = (
  request: Request,
  params: P,
  context: C,
) => Response | Promise<Response>;

export interface Route {
  method: Method;
  path: string;
  handler: Handler;
  middleware: readonly AnyMiddleware[];
}

export interface RouteOptions<M extends readonly AnyMiddleware[] = readonly AnyMiddleware[]> {
  /** 只包住這條路由，在全域 middleware 之後、handler 之前依陣列順序執行。 */
  middleware?: M;
}

export interface AppOptions {
  routes: readonly Route[];
  /**
   * 依陣列順序由外往內包住每個請求，包含找不到路由的請求。
   * 不能提供 context，要交資料給 handler 的 middleware 掛在路由上。
   */
  middleware?: readonly Middleware[];
  logger?: Logger;
}

/** 宣告一條路由。params 的型別由 path 推導，context 由 middleware 推導。 */
export function route<const Path extends string>(
  method: Method,
  path: Path,
  handler: Handler<InferRouteParams<Path>>,
): Route;
// options 要排在 handler 前面：TypeScript 由左到右推導，
// 先看到 middleware，handler 才拿得到 context 的型別。M 不可加預設值，
// 否則直接寫在陣列裡的泛型工廠（validateBody(schema)）推導不出來。
export function route<const Path extends string, const M extends readonly AnyMiddleware[]>(
  method: Method,
  path: Path,
  options: RouteOptions<M>,
  handler: Handler<InferRouteParams<Path>, NoInfer<Context<M>>>,
): Route;
export function route(method: Method, path: string, second: unknown, third?: unknown): Route {
  const handler = (third ?? second) as Handler;
  const options = third === undefined ? {} : (second as RouteOptions);
  return { method, path, handler, middleware: options.middleware ?? [] };
}

export function createApp({ routes, middleware = [], logger = console }: AppOptions): App {
  const router = createRouter<Route>();
  for (const [index, item] of routes.entries()) {
    const { method, path } = item;
    const duplicate = routes
      .slice(0, index)
      .find((other) => other.method === method && compareRoutes(other.path, path) === "equal");
    if (duplicate) throw new Error(`路由重複：${method} ${duplicate.path} 與 ${path}`);
    addRoute(router, method, path, item);
  }
  const methods = [...new Set(routes.map((item) => item.method))];

  const match = (method: string, path: string) =>
    findRoute(router, method, path) ??
    (method === "HEAD" ? findRoute(router, "GET", path) : undefined);

  async function dispatch(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    const found = match(request.method, pathname);
    if (found) {
      matchedRoutes.set(request, found.data.path);
      const params = decodeParams(found.params ?? {});
      if (params === undefined) {
        return toProblemResponse(new HttpError(400, { detail: "路徑的編碼格式錯誤" }));
      }
      const { handler, middleware } = found.data;
      return await runMiddleware(
        middleware,
        request,
        async (context) => await handler(request, params, context),
      );
    }
    const allowed = methods.filter((method) => findRoute(router, method, pathname));
    if (allowed.length === 0) return toProblemResponse(new HttpError(404));
    if (allowed.includes("GET") && !allowed.includes("HEAD")) allowed.push("HEAD");
    return toProblemResponse(new HttpError(405, { headers: { allow: allowed.join(", ") } }));
  }

  return {
    async fetch(request) {
      let response: Response;
      try {
        response = await runMiddleware(middleware, request, () => dispatch(request));
      } catch (error) {
        response = toProblemResponse(error);
        // 4xx 是用戶端的問題，不寫 log。
        if (response.status >= 500) {
          // 不記完整網址，query string 常帶 token。
          logger.error("請求處理失敗", {
            error,
            requestId: getRequestId(request),
            method: request.method,
            path: new URL(request.url).pathname,
          });
        }
      }
      response = withRequestId(request, response);
      return request.method === "HEAD" ? new Response(null, response) : response;
    },
  };
}

/** rou3 不解碼參數。編碼格式錯誤時回傳 undefined。 */
function decodeParams(params: Record<string, string>): Params | undefined {
  try {
    return Object.fromEntries(
      Object.entries(params).map(([name, value]) => [name, decodeURIComponent(value)]),
    );
  } catch {
    return undefined;
  }
}
