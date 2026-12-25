import { type Connection, noConnection, plainAddress } from "./connection.ts";
import type { Base } from "./context.ts";
import { assertCorsFirst, assertNoCors } from "./cors.ts";
import { HttpError, toProblemResponse } from "./errors.ts";
import {
  assertLimits,
  bodyTooLarge,
  clientGone,
  defaultLimits,
  type Limits,
  limitRequest,
  until,
} from "./limits.ts";
import type { Logger } from "./logger.ts";
import { type AnyStep, type Chain, run } from "./pipeline.ts";
import { filterReply } from "./reply.ts";
import { getRequestId, requestIdHeader } from "./request-id.ts";
import { withDefaultHeaders } from "./response-headers.ts";
import { type AuditedRoute, audit, auditScopes, type Zone } from "./router/audit.ts";
import { checkMethod, dispatch } from "./router/dispatch.ts";
import { createMatcher } from "./router/matcher.ts";
import { canonicalPath, pathOf } from "./router/path.ts";
import { parsePattern } from "./router/pattern.ts";
import { buildTries } from "./router/trie.ts";
import type { Group, Item, Items, RequestSchemas, Route, RouteOptions } from "./routes.ts";
import { type SecuritySchemes, securityOf } from "./security.ts";
import { setExchange } from "./shutdown.ts";
import { openSocket, SocketResponse } from "./socket.ts";

/** app 對外的進入點，只使用 Web 標準的 Request 與 Response。 */
export interface App {
  fetch(request: Request): Response | Promise<Response>;
  /**
   * adapter 改呼叫這個，才有用戶端位址、關閉通知和 WebSocket。省略時 adapter 呼叫 fetch。
   * 自己包裝 createApp 的結果時，兩個都要轉交。
   */
  serve?(request: Request, connection: Connection): Response | Promise<Response>;
}

/** 組裝後的一條路由，path 包含外層的前綴。 */
export interface RouteInfo {
  readonly method: string;
  readonly path: string;
  readonly schemas: RequestSchemas;
  readonly options: RouteOptions;
  /** 每個標明登入方式的 guard 各一項，全部都要通過。 */
  readonly security: readonly SecuritySchemes[];
}

/** createApp 的結果。routes 用來產生文件，處理請求時用不到。 */
export interface AssembledApp extends App {
  serve(request: Request, connection: Connection): Promise<Response>;
  readonly routes: readonly RouteInfo[];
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

/** group 底下剩餘的路徑。步驟看到的參數不包含它。 */
const rest = "$rest";

/** 前綴本身和它底下的一切。 */
const region = (prefix: string) => (prefix ? [prefix, `${prefix}/*${rest}`] : [`/*${rest}`]);

/** 把宣告組裝成 app：檢查路由衝突與稽核 guard，再建立比對器。 */
export function createApp(
  items: Items<Base>,
  {
    logger = console,
    maxBodyBytes = defaultLimits.maxBodyBytes,
    timeoutMs = defaultLimits.timeoutMs,
  }: AppOptions = {},
): AssembledApp {
  const defaults: Limits = { maxBodyBytes, timeoutMs };
  assertLimits(defaults);

  const routes: { method: string; path: string; endpoint: Endpoint }[] = [];
  const infos: RouteInfo[] = [];
  const audited: AuditedRoute[] = [];
  const groups: (Zone & { steps: readonly AnyStep[] })[] = [];

  const addRoute = (route: Route<never>, prefix: string, inherited: readonly AnyStep[]) => {
    const { method, handler, schemas, options } = route;
    const { bypasses = [], responses, hidden: __, ...limits } = options;
    const path = join(prefix, route.path) || "/";
    const steps = [...inherited, ...route.steps];
    checkMethod(method);
    assertNoCors(`${method} ${path}`, route.steps);
    assertLimits({ ...defaults, ...limits });
    routes.push({
      method,
      path,
      endpoint: {
        steps,
        handler: filterReply(`${method} ${path}`, handler, responses),
        route: path,
        limits,
      },
    });
    infos.push({ method, path, schemas, options, security: securityOf(steps) });
    audited.push({
      label: `${method} ${path}`,
      pattern: parsePattern(path),
      guards: guardsOf(steps),
      bypasses,
    });
  };
  const addGroup = (group: Group<never>, prefix: string, inherited: readonly AnyStep[]) => {
    const path = join(prefix, group.prefix);
    const { segs, wild } = path ? parsePattern(path) : { segs: [], wild: false };
    if (wild || path.endsWith("/")) throw new SyntaxError(`group 前綴 "${path}" 不合法`);
    if (groups.some((g) => JSON.stringify(g.prefix) === JSON.stringify(segs))) {
      throw new SyntaxError(`前綴 "${path || "/"}" 被宣告了兩次`);
    }
    const steps = [...inherited, ...group.steps];
    assertCorsFirst(path || "/", steps);
    groups.push({ label: path || "/", prefix: segs, guards: guardsOf(steps), steps });
    add(group.items, path, steps);
  };
  // 型別檢查在宣告時完成，這裡只負責攤平。
  const add = (list: Items<never>, prefix: string, inherited: readonly AnyStep[]) => {
    for (const item of Object.values(list) as Item<never>[]) {
      if (item.kind === "group") addGroup(item, prefix, inherited);
      else addRoute(item, prefix, inherited);
    }
  };
  add(items, "", []);

  const match = createMatcher(
    buildTries(routes),
    routes.map((item) => item.endpoint),
  );
  const methods = [...new Set(routes.map((item) => item.method))];
  audit(audited, groups);

  const regions = groups.flatMap(({ label, guards, steps }) =>
    region(label === "/" ? "" : label).map((path) => ({ label, guards, steps, path })),
  );
  auditScopes(regions.map((item) => ({ ...item, pattern: parsePattern(item.path) })));
  const findGroup = createMatcher(
    buildTries(regions.map(({ path }) => ({ method: "", path }))),
    regions.map((item) => item.steps),
  );
  const siteSteps = groups.find((s) => s.prefix.length === 0)?.steps ?? [];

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

    const group = findGroup("", path);
    const { [rest]: _, ...params } = group?.params ?? {};
    const steps = group?.handler ?? [];
    if (found.kind === "notFound") return { endpoint: reject(steps, new HttpError(404)), params };

    const headers = { allow: found.allow.join(", ") };
    const endpoint: Endpoint =
      found.kind === "describe"
        ? { steps, limits: {}, handler: () => new Response(null, { status: 204, headers }) }
        : reject(steps, new HttpError(405, { headers }));
    return { endpoint, params };
  }

  return {
    routes: infos,
    fetch: (request) => serve(request, noConnection),
    serve,
  };

  async function serve(
    original: Request,
    { clientAddress, shutdown, upgrade }: Connection,
  ): Promise<Response> {
    const path = canonicalPath(pathOf(original.url));
    // 比對要在建立 request 之前，才知道套用哪一組限制。
    const { endpoint, params } = resolve(original.method, path);
    const limits = { ...defaults, ...endpoint.limits };
    const { request, signal, abort, deadline, clear } = limitRequest(original, limits);
    // 不記完整網址，query string 常帶 token。
    const logError = (message: string, error: unknown) =>
      logger.error(message, {
        error,
        requestId: getRequestId(request),
        method: request.method,
        path: path ?? "(不合法)",
      });
    setExchange(request, {
      shutdown,
      abort,
      logError: (error) => logError("回應傳送失敗", error),
    });

    const c = {
      request,
      params,
      // 不用 request.signal：在 Node 上，Request 被回收後它就不會再中止。
      signal,
      route: endpoint.route,
      requestId: getRequestId(request),
      clientAddress: plainAddress(clientAddress),
    };
    // 宣告的長度已經超過就不必等 handler 去讀。
    const precheck = () => {
      if (Number(request.headers.get("content-length") ?? 0) > limits.maxBodyBytes) {
        throw bodyTooLarge(limits.maxBodyBytes);
      }
    };

    const { steps, handler } = endpoint;
    const chain: Chain = { steps, handler, precheck, deadline };
    let response: Response;
    // 有值代表請求失敗過，包含已經被 wrap 轉成回應的錯誤。
    let failure: Chain["failure"];
    try {
      // wrap 自己卡住時由這一層回應。
      response = await until(() => run(chain, c), deadline, { yieldFirst: true });
      failure = chain.failure;
      if (response instanceof SocketResponse) {
        if (!upgrade) throw new HttpError(501, { detail: "這個平台還不支援 WebSocket" });
        const { requestId } = c;
        const session = { ...response.session, signal, abort, shutdown, logger, requestId };
        return upgrade({
          headers: new Headers({ [requestIdHeader]: requestId }),
          open: (transport) => openSocket(transport, session),
        });
      }
      response = withDefaultHeaders(request, response);
    } catch (error) {
      response = withDefaultHeaders(request, toProblemResponse(error));
      failure = { error };
    } finally {
      clear();
    }
    // 4xx 是用戶端的問題，不寫 log。用戶端先離線造成的失敗也不是伺服器的錯誤。
    if (failure && response.status >= 500 && !clientGone(signal)) {
      logError("請求處理失敗", failure.error);
    }
    if (request.method !== "HEAD") return response;
    // HEAD 沒有 body，串流要取消，否則來源不會停。
    response.body?.cancel().catch(() => {});
    return new Response(null, response);
  }
}
