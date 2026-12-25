import type { Logger } from "../logger.ts";
import type { Base } from "../request/context.ts";
import { assertLimits, defaultLimits, type Limits } from "../request/limits.ts";
import { assemble, type RouteInfo } from "./assemble.ts";
import { type App, type Connection, noConnection } from "./connection.ts";
import { respond } from "./respond.ts";
import type { Items } from "./routes.ts";

/** createApp 的結果。routes 用來產生文件，處理請求時用不到。 */
export interface AssembledApp extends App {
  serve(request: Request, connection: Connection): Promise<Response>;
  readonly routes: readonly RouteInfo[];
}

export interface AppOptions extends Partial<Limits> {
  logger?: Logger;
}

/** 把宣告組裝成 app。宣告有問題時在這裡就報錯，不必等到第一個請求。 */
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
