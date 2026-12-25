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

/** A route after assembly. `path` includes the prefixes of its groups. */
export interface RouteInfo {
  readonly method: string;
  readonly path: string;
  readonly schemas: RequestSchemas;
  readonly options: RouteOptions;
  /** One entry for each guard that describes sign-in. A request has to satisfy all of them. */
  readonly security: readonly SecuritySchemes[];
}

/** The steps and handler that answer a request. */
export interface Endpoint {
  steps: readonly AnyStep[];
  handler: (c: never) => Response | Promise<Response>;
  route?: string;
  limits: Partial<Limits>;
}

/**
 * `path` is normalized, and undefined if it was invalid. There's a result even if no route matches.
 */
export type Resolve = (
  method: string,
  path: string | undefined,
) => { endpoint: Endpoint; params: Record<string, string> };

/** "/" means the prefix itself, and "" is the prefix of the whole site. */
function join(prefix: string, path: string): string {
  if (path[0] !== "/") throw new SyntaxError(`"${path}" must start with "/"`);
  return path === "/" ? prefix : prefix + path;
}

const guardsOf = (steps: readonly AnyStep[]) => steps.filter((step) => typeof step === "function");

/** The rest of a path under a group. Steps don't see it in their parameters. */
const rest = "$rest";

/** The prefix itself and everything below it. */
const region = (prefix: string) => (prefix ? [prefix, `${prefix}/*${rest}`] : [`/*${rest}`]);

/**
 * Flattens the declarations, checks for conflicts and missing guards, and then builds the matcher.
 * Nothing changes after that.
 */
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
    if (wild || path.endsWith("/")) throw new SyntaxError(`Invalid group prefix "${path}"`);
    if (groups.some((g) => JSON.stringify(g.prefix) === JSON.stringify(segs))) {
      throw new SyntaxError(`The prefix "${path || "/"}" is declared twice`);
    }
    const steps = [...inherited, ...group.steps];
    assertCorsFirst(path || "/", steps);
    groups.push({ label: path || "/", prefix: segs, guards: guardsOf(steps), steps });
    add(group.items, path, steps);
  };
  // The types were checked at declaration. This only flattens.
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

  /** Decides which steps and handler answer a request, even if no route matches. */
  const resolve: Resolve = (method, path) => {
    const reject = (steps: readonly AnyStep[], error: HttpError): Endpoint => ({
      steps,
      limits: {},
      handler: () => {
        throw error;
      },
    });
    if (path === undefined) {
      const error = new HttpError(400, { detail: "Invalid URL path" });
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
