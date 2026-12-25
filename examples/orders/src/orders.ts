import { events, HttpError, reply, routes, validate } from "@soyts/core";
import * as v from "valibot";
import { loadOwnOrderFrom, type SignedIn, transactionOn } from "./auth.ts";
import type { Database, Order, Tx, User } from "./db.ts";

export const NewOrder = v.object({
  item: v.pipe(v.string(), v.minLength(1), v.maxLength(100)),
  quantity: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(100)),
});

/** A CSV file with an item and a quantity on each line. */
export const OrderImport = v.object({
  file: v.pipe(v.file(), v.maxSize(64 * 1024)),
});

/** The order as clients see it. */
export const OrderView = v.object({
  id: v.string(),
  userId: v.string(),
  item: v.string(),
  quantity: v.number(),
  status: v.picklist(["open", "cancelled"]),
});

/** Live status of an order. */
export const OrderEvents = events({ order: OrderView });

/** Extra fields of a 409, which are the `extensions` of the HttpError. */
export const OrderConflict = v.pipe(
  v.object({ currentStatus: OrderView.entries.status }),
  v.description("The status of the order doesn't allow this"),
);

const { get, post } = routes<SignedIn>();

// A plain object, shared by spreading it.
const ownOrder = { 200: OrderView, 404: "The order doesn't exist or isn't yours" };

export function orderRoutes(db: Database) {
  const loadOwnOrder = loadOwnOrderFrom(db);
  const transaction = transactionOn(db);

  return {
    list: get("/", { responses: { 200: v.array(OrderView) } }).handle(async (c) =>
      reply(200, await db.ordersOf(c.user.id)),
    ),
    create: post("/", { responses: { 201: OrderView } })
      .body(NewOrder)
      .wrap(transaction)
      .handle(createOrder),
    import: post("/import", { responses: { 201: v.array(OrderView) } })
      .form(OrderImport)
      .wrap(transaction)
      .handle(importOrders),
    show: get("/:id", { responses: ownOrder })
      .use(loadOwnOrder)
      .handle((c) => reply(200, c.order)),
    events: get("/:id/events", { responses: { ...ownOrder, 200: OrderEvents } })
      .use(loadOwnOrder)
      .handle((c) =>
        OrderEvents.respond(c, async function* () {
          for await (const order of db.watchOrder(c.order.id, c.signal)) {
            yield { event: "order", data: order };
            // A cancelled order never changes again. The client closes the stream when it gets this
            // event. Otherwise, it would connect again.
            if (order.status === "cancelled") return;
          }
        }),
      ),
    cancel: post("/:id/cancel", { responses: { ...ownOrder, 409: OrderConflict } })
      .use(loadOwnOrder)
      .wrap(transaction)
      .handle(cancelOrder),
  };
}

export async function createOrder(c: { user: User; tx: Tx; body: v.InferOutput<typeof NewOrder> }) {
  const order = await c.tx.insert({ userId: c.user.id, ...c.body });
  return reply(201, order);
}

/** Rejects the whole file if one line is invalid. */
export async function importOrders(c: {
  user: User;
  tx: Tx;
  form: v.InferOutput<typeof OrderImport>;
}) {
  const lines = (await c.form.file.text()).split(/\r?\n/).filter((line) => line.trim() !== "");
  const rows = lines.map((line) => {
    const comma = line.lastIndexOf(",");
    return { item: line.slice(0, comma).trim(), quantity: Number(line.slice(comma + 1)) };
  });
  const orders: Order[] = [];
  for (const order of await validate(v.array(NewOrder), rows)) {
    orders.push(await c.tx.insert({ userId: c.user.id, ...order }));
  }
  return reply(201, orders);
}

async function cancelOrder(c: { order: Order; tx: Tx }) {
  if (c.order.status !== "open") {
    const extensions = { currentStatus: c.order.status };
    throw new HttpError(409, { detail: "The order is already cancelled", extensions });
  }
  return reply(200, await c.tx.cancel(c.order.id));
}
