import { createApp, type Logger, requestLog, routes } from "@soyts/core";
import { telemetry } from "@soyts/otel";
import { Credentials, loginWith, requireAdmin, requireUserWith } from "./auth.ts";
import type { Database } from "./db.ts";
import { orderRoutes } from "./orders.ts";
import type { Tokens } from "./token.ts";

export interface Deps {
  db: Database;
  tokens: Tokens;
  logger: Logger;
}

const { get, post, group } = routes();

export function createOrdersApp({ db, tokens, logger }: Deps) {
  // guard 建立一次再共用：稽核比對的是函式本身。
  const requireUser = requireUserWith(db, tokens);

  const admin = {
    orders: get("/orders").handle(async () => Response.json(await db.allOrders())),
  };
  const site = [
    post("/login").body(Credentials).handle(loginWith(db, tokens)),
    group("/orders", [requireUser], orderRoutes(db)),
    group("/admin", [requireUser, requireAdmin], admin),
    // 受保護前綴裡的公開路由要寫在 group 外面，並標明例外。
    get("/admin/login", { bypasses: ["/admin"] }).handle(() => new Response("用 POST /login 登入")),
  ];
  return createApp([group("/", [telemetry(), requestLog({ logger })], site)], { logger });
}
