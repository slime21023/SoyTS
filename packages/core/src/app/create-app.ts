import type { Logger } from "../logger.ts";
import type { Base } from "../request/context.ts";
import { assertLimits, defaultLimits, type Limits } from "../request/limits.ts";
import { assemble, type RouteInfo } from "./assemble.ts";
import { type App, type Connection, noConnection } from "./connection.ts";
import { respond } from "./respond.ts";
import type { Items } from "./routes.ts";

/** The result of createApp. `routes` is for generating documents and isn't used for requests. */
export interface AssembledApp extends App {
  serve(request: Request, connection: Connection): Promise<Response>;
  readonly routes: readonly RouteInfo[];
}

export interface AppOptions extends Partial<Limits> {
  logger?: Logger;
}

/**
 * Assembles declarations into an app.
 *
 * It throws if something is wrong with them, instead of waiting for the first request. Examples are
 * two routes that match the same paths (RouteConflictError) and a route that could bypass the guard
 * of a group (GuardBypassError).
 */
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
  const { routes, resolve } = assemble(items, defaults);
  const responder = { resolve, defaults, logger };
  const serve = (request: Request, connection: Connection) =>
    respond(responder, request, connection);
  return { routes, fetch: (request) => serve(request, noConnection), serve };
}
