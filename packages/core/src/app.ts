import { addRoute, compareRoutes, createRouter, findRoute, type InferRouteParams } from "rou3";
import type { Logger } from "./logger.ts";

/** app 對外的進入點，只使用 Web 標準的 Request 與 Response。 */
export interface App {
  fetch(request: Request): Response | Promise<Response>;
}

export type Method = "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE" | "OPTIONS";

export type Params = Record<string, string | undefined>;

export type Handler<P = Params> = (request: Request, params: P) => Response | Promise<Response>;

export type Middleware = (
  request: Request,
  next: () => Promise<Response>,
) => Response | Promise<Response>;

export interface Route {
  method: Method;
  path: string;
  handler: Handler;
  middleware: readonly Middleware[];
}

export interface RouteOptions {
  /** 只包住這條路由，在全域 middleware 之後、handler 之前依陣列順序執行。 */
  middleware?: readonly Middleware[];
}

export interface AppOptions {
  routes: readonly Route[];
  /** 依陣列順序由外往內包住每個請求，包含找不到路由的請求。 */
  middleware?: readonly Middleware[];
  logger?: Logger;
}

/** 宣告一條路由。params 的型別由 path 推導。 */
export function route<const Path extends string>(
  method: Method,
  path: Path,
  handler: Handler<InferRouteParams<Path>>,
  { middleware = [] }: RouteOptions = {},
): Route {
  return { method, path, handler: handler as unknown as Handler, middleware };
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
      const params = decodeParams(found.params ?? {});
      if (params === undefined) return new Response("Bad Request", { status: 400 });
      const { handler, middleware } = found.data;
      return await run(middleware, request, async () => await handler(request, params));
    }
    const allowed = methods.filter((method) => findRoute(router, method, pathname));
    if (allowed.length === 0) return new Response("Not Found", { status: 404 });
    if (allowed.includes("GET") && !allowed.includes("HEAD")) allowed.push("HEAD");
    return new Response("Method Not Allowed", {
      status: 405,
      headers: { allow: allowed.join(", ") },
    });
  }

  return {
    async fetch(request) {
      let response: Response;
      try {
        response = await run(middleware, request, () => dispatch(request));
      } catch (error) {
        // 不把錯誤內容回給用戶端。
        logger.error("未處理的錯誤", { error, method: request.method, url: request.url });
        response = new Response("Internal Server Error", { status: 500 });
      }
      return request.method === "HEAD" ? new Response(null, response) : response;
    },
  };
}

/** 由外往內執行 middleware，最後執行 last。 */
function run(
  middleware: readonly Middleware[],
  request: Request,
  last: () => Promise<Response>,
): Promise<Response> {
  return middleware.reduceRight<() => Promise<Response>>(
    (next, current) => async () => await current(request, next),
    last,
  )();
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
