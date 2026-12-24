import { body, createApp, type Logger, requestLog } from "@soyts/core";
import { Credentials, loginWith, requireAdmin, requireUserWith } from "./auth.ts";
import type { Database } from "./db.ts";
import { orderRoutes } from "./orders.ts";
import type { Tokens } from "./token.ts";

export interface Deps {
  db: Database;
  tokens: Tokens;
  logger: Logger;
}

export function createOrdersApp({ db, tokens, logger }: Deps) {
  // guard 建立一次再共用：稽核比對的是函式本身。
  const requireUser = requireUserWith(db, tokens);

  // 步驟先存成常數：直接寫在陣列裡、handler 又另外宣告時推導不出型別（見 FINDINGS.md）。
  const credentials = body(Credentials);

  return createApp(
    (app) => {
      app.scope("/", [requestLog({ logger })], (site) => {
        site.post("/login", [credentials], loginWith(db, tokens));
        site.scope("/orders", [requireUser], orderRoutes(db));
        site.scope("/admin", [requireUser, requireAdmin], (admin) => {
          admin.get("/orders", async () => Response.json(await db.allOrders()));
        });
        // 受保護前綴裡的公開路由要寫在 scope 外面，並標明例外。
        site.get("/admin/login", () => new Response("用 POST /login 登入"), {
          bypasses: ["/admin"],
        });
      });
    },
    { logger },
  );
}
