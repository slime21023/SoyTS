import { HttpError, routes } from "@soyts/core";
import * as v from "valibot";
import { loadOwnOrderFrom, type SignedIn, transactionOn } from "./auth.ts";
import type { Database, Order, Tx, User } from "./db.ts";

export const NewOrder = v.object({
  item: v.pipe(v.string(), v.minLength(1), v.maxLength(100)),
  quantity: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(100)),
});

const { get, post } = routes<SignedIn>();

export function orderRoutes(db: Database) {
  const loadOwnOrder = loadOwnOrderFrom(db);
  const transaction = transactionOn(db);

  return {
    list: get("/").handle(async (c) => Response.json(await db.ordersOf(c.user.id))),
    create: post("/").body(NewOrder).wrap(transaction).handle(createOrder),
    show: get("/:id")
      .use(loadOwnOrder)
      .handle((c) => Response.json(c.order)),
    cancel: post("/:id/cancel").use(loadOwnOrder).wrap(transaction).handle(cancelOrder),
  };
}

export function createOrder(c: { user: User; tx: Tx; body: v.InferOutput<typeof NewOrder> }) {
  const order = c.tx.insert({ userId: c.user.id, ...c.body });
  return Response.json(order, { status: 201 });
}

function cancelOrder(c: { order: Order; tx: Tx }) {
  if (c.order.status !== "open") throw new HttpError(409, { detail: "訂單已經取消" });
  return Response.json(c.tx.cancel(c.order.id));
}
