import { body, HttpError, type Scope } from "@soyts/core";
import * as v from "valibot";
import { loadOwnOrderFrom, type SignedIn, transactionOn } from "./auth.ts";
import type { Database, Order, Tx, User } from "./db.ts";

export const NewOrder = v.object({
  item: v.pipe(v.string(), v.minLength(1), v.maxLength(100)),
  quantity: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(100)),
});

export function orderRoutes(db: Database) {
  const loadOwnOrder = loadOwnOrderFrom(db);
  const transaction = transactionOn(db);
  // 步驟先存成常數：直接寫在陣列裡、handler 又另外宣告時推導不出型別（見 FINDINGS.md）。
  const newOrder = body(NewOrder);

  return (orders: Scope<SignedIn>) => {
    orders.get("/", async (c) => Response.json(await db.ordersOf(c.user.id)));
    orders.post("/", [newOrder, transaction], createOrder);
    orders.get("/:id", [loadOwnOrder], (c) => Response.json(c.order));
    orders.post("/:id/cancel", [loadOwnOrder, transaction], cancelOrder);
  };
}

function createOrder(c: { user: User; tx: Tx; body: v.InferOutput<typeof NewOrder> }) {
  const order = c.tx.insert({ userId: c.user.id, ...c.body });
  return Response.json(order, { status: 201 });
}

function cancelOrder(c: { order: Order; tx: Tx }) {
  if (c.order.status !== "open") throw new HttpError(409, { detail: "訂單已經取消" });
  return Response.json(c.tx.cancel(c.order.id));
}
