// Unit tests that don't sign in or assemble the app. orders.test.ts tests access control with the
// complete app.
import { expect, test } from "bun:test";
import { send } from "@soyts/core/testing";
import { requireAdmin, transactionOn } from "../src/auth.ts";
import { type Database, memoryDatabase, type Tx, type User } from "../src/db.ts";
import { createOrder, orderRoutes } from "../src/orders.ts";

const ann: User = { id: "u1", name: "ann", role: "user", passwordHash: "" };
const given = { user: ann };

test("handlers and guards are functions that a test can call", async () => {
  const tx = { insert: async (order) => ({ id: "1", status: "open", ...order }) } as Tx;
  const response = await createOrder({ user: ann, tx, body: { item: "tea", quantity: 1 } });
  expect(response.status).toBe(201);
  expect(() => requireAdmin({ user: ann })).toThrow();
});

test("the wrap rolls back when a later step fails", async () => {
  const log: string[] = [];
  const tx = { commit: async () => log.push("commit"), rollback: async () => log.push("rollback") };
  const db = { begin: async () => tx } as unknown as Database;
  const failing = async () =>
    transactionOn(db).around({} as never, () => Promise.reject(new Error("x")));
  await expect(failing()).rejects.toThrow("x");
  expect(log).toEqual(["rollback"]);
});

test("a single route runs with validation, steps, and error handling", async () => {
  const { create, show, cancel } = orderRoutes(memoryDatabase([]));
  expect((await send(create, { given, body: { item: "", quantity: 1 } })).status).toBe(422);
  expect((await send(create, { given, body: { item: "tea", quantity: 1 } })).status).toBe(201);

  const params = { id: "1" };
  expect((await send(show, { given: { user: { ...ann, id: "u2" } }, params })).status).toBe(404);
  expect((await send(cancel, { given, params })).status).toBe(200);
  expect((await send(cancel, { given, params })).status).toBe(409);
});
