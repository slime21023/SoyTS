import { HttpError } from "../request/errors.ts";
import { assertLimits, type Limits } from "../request/limits.ts";
import type { AnyStep } from "../request/pipeline.ts";
import { filterReply } from "../responses/reply.ts";
import { type AuditedRoute, audit, auditScopes, type Zone } from "../router/audit.ts";
import { checkMethod, dispatch } from "../router/dispatch.ts";
import { createMatcher } from "../router/matcher.ts";
import { parsePattern } from "../router/pattern.ts";
import { buildTries } from "../router/trie.ts";
import { assertCorsFirst, assertNoCors } from "../steps/cors.ts";
import type { Group, Item, Items, RequestSchemas, Route, RouteOptions } from "./routes.ts";
import { type SecuritySchemes, securityOf } from "./security.ts";

/** 組裝後的一條路由，path 包含外層的前綴。 */
export interface RouteInfo {
  readonly method: string;
  readonly path: string;
  readonly schemas: RequestSchemas;
  readonly options: RouteOptions;
  /** 每個標明登入方式的 guard 各一項，全部都要通過。 */
  readonly security: readonly SecuritySchemes[];
}

/** 由哪些步驟和 handler 回應。 */
export interface Endpoint {
  steps: readonly AnyStep[];
  handler: (c: never) => Response | Promise<Response>;
  route?: string;
  limits: Partial<Limits>;
}

/** path 是正規化後的路徑，undefined 代表寫法不合法。沒有路由符合時也會有結果。 */
export type Resolve = (
  method: string,
  path: string | undefined,
) => { endpoint: Endpoint; params: Record<string, string> };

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

/** 把宣告攤平，檢查路由衝突與稽核 guard，再建立比對器。之後不再改變。 */
export function assemble(
  items: Items<never>,
  defaults: Limits,
): { routes: readonly RouteInfo[]; resolve: Resolve } {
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
  const resolve: Resolve = (method, path) => {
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
  };

  return { routes: infos, resolve };
}
