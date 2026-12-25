import { cors, createApp, type Logger, reply, requestLog, routes } from "@soyts/core";
import { telemetry } from "@soyts/otel";
import { swaggerUi } from "@soyts/swagger-ui";
import * as v from "valibot";
import { Credentials, loginWith, requireAdmin, requireUserWith, Token } from "./auth.ts";
import type { Database } from "./db.ts";
import { OrderView, orderRoutes } from "./orders.ts";
import type { Tokens } from "./token.ts";

export interface Deps {
  db: Database;
  tokens: Tokens;
  logger: Logger;
  /** Websites that may call the API from a browser. */
  corsOrigins?: readonly string[];
  /** Leave this out to serve no OpenAPI document. */
  docs?: { path: string; pagePath: string; document: object };
}

const { get, post, group } = routes();

export function createOrdersApp({ db, tokens, logger, corsOrigins = [], docs }: Deps) {
  // Create the guard once and share it, because the audit compares functions by identity.
  const requireUser = requireUserWith(db, tokens);

  const admin = {
    orders: get("/orders", { responses: { 200: v.array(OrderView) } }).handle(async () =>
      reply(200, await db.allOrders()),
    ),
  };
  const site = [
    post("/login", { responses: { 200: Token, 401: "Wrong username or password" } })
      .body(Credentials)
      .handle(loginWith(db, tokens)),
    group("/orders", [requireUser], orderRoutes(db)),
    group("/admin", [requireUser, requireAdmin], admin),
    // A public route under a protected prefix goes outside the group and marks the exception.
    get("/admin/login", { bypasses: ["/admin"], hidden: true }).handle(
      () => new Response("Sign in with POST /login"),
    ),
    // The document lists the admin routes. To keep them private, move these two routes into a group
    // with a guard.
    ...(docs
      ? [
          get(docs.path, { hidden: true }).handle(() => Response.json(docs.document)),
          get(docs.pagePath, { hidden: true }).handle(swaggerUi(docs.document)),
        ]
      : []),
  ];
  // cors goes first so that a response after a timeout also has CORS headers.
  const steps = [cors({ origins: corsOrigins }), telemetry(), requestLog({ logger })] as const;
  return createApp([group("/", steps, site)], { logger });
}
