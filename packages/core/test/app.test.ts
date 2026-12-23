import { expect, test } from "bun:test";
import { createApp, type Logger, type Middleware, route } from "../src/index.ts";

const app = createApp({
  routes: [
    route("GET", "/users/:id", (_request, { id }) => new Response(id satisfies string)),
    route("POST", "/users", () => new Response(null, { status: 201 })),
  ],
});

const call = (path: string, method = "GET") =>
  app.fetch(new Request(`http://localhost${path}`, { method }));

test("比對路由並解碼參數", async () => {
  expect(await (await call("/users/a%20b")).text()).toBe("a b");
});

test("參數編碼錯誤回 400", async () => {
  expect((await call("/users/%E0%A4%A")).status).toBe(400);
});

test("找不到路徑回 404，方法不符回 405", async () => {
  expect((await call("/nothing")).status).toBe(404);
  const response = await call("/users/1", "DELETE");
  expect(response.status).toBe(405);
  expect(response.headers.get("allow")).toBe("GET, HEAD");
});

test("HEAD 沿用 GET 路由但沒有 body", async () => {
  const response = await call("/users/1", "HEAD");
  expect(response.status).toBe(200);
  expect(response.body).toBeNull();
});

test("路由重複時在建立 app 時丟出錯誤", () => {
  const handler = () => new Response();
  expect(() =>
    createApp({ routes: [route("GET", "/a/:x", handler), route("GET", "/a/:y", handler)] }),
  ).toThrow("路由重複");
});

test("middleware 依順序包住請求，包含 404", async () => {
  const calls: string[] = [];
  const trace =
    (name: string): Middleware =>
    async (_request, next) => {
      calls.push(`${name}:in`);
      const response = await next();
      calls.push(`${name}:out`);
      return response;
    };
  const traced = createApp({ routes: [], middleware: [trace("a"), trace("b")] });
  await traced.fetch(new Request("http://localhost/"));
  expect(calls).toEqual(["a:in", "b:in", "b:out", "a:out"]);
});

test("未處理的錯誤回 500，細節只寫進 log", async () => {
  const logged: string[] = [];
  const logger: Logger = { info() {}, warn() {}, error: (message) => logged.push(message) };
  const failing = createApp({
    logger,
    routes: [
      route("GET", "/", () => {
        throw new Error("secret");
      }),
    ],
  });
  const response = await failing.fetch(new Request("http://localhost/"));
  expect(response.status).toBe(500);
  expect(await response.text()).not.toContain("secret");
  expect(logged).toHaveLength(1);
});

test("路由的 middleware 只包住該路由，在全域之後執行", async () => {
  const calls: string[] = [];
  const trace =
    (name: string): Middleware =>
    async (_request, next) => {
      calls.push(name);
      return await next();
    };
  const handler = () => new Response();
  const scoped = createApp({
    middleware: [trace("global")],
    routes: [
      route("GET", "/private", handler, { middleware: [trace("a"), trace("b")] }),
      route("GET", "/public", handler),
    ],
  });

  await scoped.fetch(new Request("http://localhost/private"));
  expect(calls.splice(0)).toEqual(["global", "a", "b"]);
  await scoped.fetch(new Request("http://localhost/public"));
  expect(calls).toEqual(["global"]);
});

test("路由的 middleware 可以擋下請求，HEAD 也一樣", async () => {
  let handled = false;
  const deny: Middleware = () => new Response(null, { status: 401 });
  const guarded = createApp({
    routes: [
      route(
        "GET",
        "/private",
        () => {
          handled = true;
          return new Response();
        },
        { middleware: [deny] },
      ),
    ],
  });

  for (const method of ["GET", "HEAD"]) {
    const response = await guarded.fetch(new Request("http://localhost/private", { method }));
    expect(response.status).toBe(401);
  }
  expect(handled).toBe(false);
});
