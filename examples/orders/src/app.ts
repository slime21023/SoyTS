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
  /** 可以從瀏覽器呼叫的網站。 */
  corsOrigins?: readonly string[];
  /** 省略時不提供 OpenAPI 文件。 */
  docs?: { path: string; pagePath: string; document: object };
}

const { get, post, group } = routes();

export function createOrdersApp({ db, tokens, logger, corsOrigins = [], docs }: Deps) {
  // guard 建立一次再共用：稽核比對的是函式本身。
  const requireUser = requireUserWith(db, tokens);

  const admin = {
    orders: get("/orders", { responses: { 200: v.array(OrderView) } }).handle(async () =>
      reply(200, await db.allOrders()),
    ),
  };
  const site = [
    post("/login", { responses: { 200: Token, 401: "帳號或密碼錯誤" } })
      .body(Credentials)
      .handle(loginWith(db, tokens)),
    group("/orders", [requireUser], orderRoutes(db)),
    group("/admin", [requireUser, requireAdmin], admin),
    // 受保護前綴裡的公開路由要寫在 group 外面，並標明例外。
    get("/admin/login", { bypasses: ["/admin"], hidden: true }).handle(
      () => new Response("用 POST /login 登入"),
    ),
    // 文件會列出管理區的路由。不想公開時，把這兩條路由放進有 guard 的 group。
    ...(docs
      ? [
          get(docs.path, { hidden: true }).handle(() => Response.json(docs.document)),
          get(docs.pagePath, { hidden: true }).handle(swaggerUi(docs.document)),
        ]
      : []),
  ];
  // cors 放最前面，逾時的回應才會帶 CORS header。
  const steps = [cors({ origins: corsOrigins }), telemetry(), requestLog({ logger })] as const;
  return createApp([group("/", steps, site)], { logger });
}
