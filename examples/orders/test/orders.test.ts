import { expect, test } from "bun:test";
import { createOrdersApp } from "../src/app.ts";
import { memoryDatabase } from "../src/db.ts";
import { createTokens, hashPassword } from "../src/token.ts";

const silent = { info() {}, warn() {}, error() {} };

async function setup() {
  const passwordHash = await hashPassword("pw");
  const db = memoryDatabase([
    { id: "u1", name: "ann", role: "user", passwordHash },
    { id: "u2", name: "bob", role: "user", passwordHash },
    { id: "u3", name: "root", role: "admin", passwordHash },
  ]);
  const tokens = await createTokens("x".repeat(32));
  const app = createOrdersApp({ db, tokens, logger: silent });

  const call = (method: string, path: string, token?: string, data?: unknown) =>
    app.fetch(
      new Request(`http://localhost${path}`, {
        method,
        headers: {
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...(data === undefined || data instanceof FormData
            ? {}
            : { "content-type": "application/json" }),
        },
        ...(data !== undefined && {
          body: data instanceof FormData ? data : JSON.stringify(data),
        }),
      }),
    );
  const login = async (name: string) =>
    (
      (await (await call("POST", "/login", undefined, { name, password: "pw" })).json()) as {
        token: string;
      }
    ).token;
  return { db, call, login, tokens };
}

const order = { item: "tea", quantity: 2 };

test("登入後建立並讀取自己的訂單", async () => {
  const { call, login } = await setup();
  const ann = await login("ann");
  const created = await call("POST", "/orders", ann, order);
  expect(created.status).toBe(201);
  expect(await created.json()).toEqual({ id: "1", userId: "u1", status: "open", ...order });
  expect((await call("GET", "/orders/1", ann)).status).toBe(200);
  expect(((await (await call("GET", "/orders", ann)).json()) as unknown[]).length).toBe(1);
});

test("密碼錯誤、沒有 token、假 token 與過期 token 都回 401", async () => {
  const { call } = await setup();
  const wrong = await call("POST", "/login", undefined, { name: "ann", password: "no" });
  expect(wrong.status).toBe(401);
  const expired = await (await createTokens("x".repeat(32), -1)).issue("u1");
  const forged = await (await createTokens("y".repeat(32))).issue("u1");
  for (const token of [undefined, "garbage", "u1.9999999999999.00", expired, forged]) {
    expect((await call("GET", "/orders", token)).status).toBe(401);
  }
});

test("別人的訂單回 404，不能讀也不能取消", async () => {
  const { call, login } = await setup();
  const ann = await login("ann");
  const bob = await login("bob");
  await call("POST", "/orders", ann, order);
  expect((await call("GET", "/orders/1", bob)).status).toBe(404);
  expect((await call("POST", "/orders/1/cancel", bob)).status).toBe(404);
  expect((await (await call("GET", "/orders", bob)).json()) as unknown[]).toEqual([]);
});

test("輸入不合規回 422，沒有寫入", async () => {
  const { db, call, login } = await setup();
  const ann = await login("ann");
  expect((await call("POST", "/orders", ann, { item: "", quantity: 0 })).status).toBe(422);
  expect(await db.allOrders()).toEqual([]);
});

test("上傳 CSV 匯入訂單，有一行不合規就整批拒絕", async () => {
  const { db, call, login } = await setup();
  const upload = (token: string | undefined, content: string) => {
    const form = new FormData();
    form.set("file", new File([content], "orders.csv", { type: "text/csv" }));
    return call("POST", "/orders/import", token, form);
  };
  expect((await upload(undefined, "tea,2")).status).toBe(401);
  const ann = await login("ann");

  const rejected = await upload(ann, "tea,2\ncake,many\n");
  expect(rejected.status).toBe(422);
  expect(await rejected.json()).toMatchObject({ errors: [{ path: [1, "quantity"] }] });
  expect((await upload(ann, "a".repeat(64 * 1024 + 1))).status).toBe(422);
  expect(await db.allOrders()).toEqual([]);

  expect((await upload(ann, "tea,2\r\ncake, 1\r\n")).status).toBe(201);
  expect(await db.allOrders()).toMatchObject([
    { userId: "u1", item: "tea", quantity: 2 },
    { userId: "u1", item: "cake", quantity: 1 },
  ]);
});

test("重複取消回 409，同時取消只有一個成功", async () => {
  const { call, login } = await setup();
  const ann = await login("ann");
  await call("POST", "/orders", ann, order);
  const both = await Promise.all([
    call("POST", "/orders/1/cancel", ann),
    call("POST", "/orders/1/cancel", ann),
  ]);
  expect(both.map((response) => response.status).sort()).toEqual([200, 409]);
  for (const response of [...both, await call("POST", "/orders/1/cancel", ann)]) {
    if (response.status === 409) {
      expect(await response.json()).toMatchObject({ currentStatus: "cancelled" });
    }
  }
  expect((await call("POST", "/orders/1/cancel", ann)).status).toBe(409);
});

test("管理員區域的權限", async () => {
  const { call, login } = await setup();
  const ann = await login("ann");
  const root = await login("root");
  expect((await call("GET", "/admin/orders")).status).toBe(401);
  expect((await call("GET", "/admin/orders", ann)).status).toBe(403);
  expect((await call("GET", "/admin/orders", root)).status).toBe(200);
  expect((await call("GET", "/admin/login")).status).toBe(200);
  // A path that doesn't exist under the prefix also needs sign-in.
  expect((await call("GET", "/admin/nothing")).status).toBe(401);
});

test("訂閱自己的訂單，取消時收到通知並結束", async () => {
  const { call, login } = await setup();
  const [ann, bob] = [await login("ann"), await login("bob")];
  await call("POST", "/orders", ann, order);
  expect((await call("GET", "/orders/1/events", bob)).status).toBe(404);

  const response = await call("GET", "/orders/1/events", ann);
  expect(response.headers.get("content-type")).toBe("text/event-stream");
  const text = response.text();
  await Bun.sleep(5);
  expect((await call("POST", "/orders/1/cancel", ann)).status).toBe(200);
  const statuses = [...(await text).matchAll(/"status":"(\w+)"/g)].map((match) => match[1]);
  expect(statuses).toEqual(["open", "cancelled"]);
});
