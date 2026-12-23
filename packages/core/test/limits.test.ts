import { expect, test } from "bun:test";
import { createApp, type Logger, requestLog, route } from "../src/index.ts";

const silent: Logger = { info() {}, warn() {}, error() {} };
const read = async (request: Request) => new Response(await request.text());
const never = () => new Promise<Response>(() => {});

const post = (app: ReturnType<typeof createApp>, path: string, size: number) =>
  app.fetch(new Request(`http://localhost${path}`, { method: "POST", body: "a".repeat(size) }));

test("body 預設上限 1 MiB，路由可以放寬", async () => {
  const app = createApp({
    routes: [
      route("POST", "/", read),
      route("POST", "/upload", { maxBodyBytes: 2 * 1024 * 1024 }, read),
    ],
  });
  expect((await post(app, "/", 1024 * 1024)).status).toBe(200);
  expect((await post(app, "/", 1024 * 1024 + 1)).status).toBe(413);
  expect((await post(app, "/upload", 2 * 1024 * 1024)).status).toBe(200);
});

test("handler 自己讀串流一樣受限", async () => {
  const app = createApp({ maxBodyBytes: 8, routes: [route("POST", "/", read)] });
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("a".repeat(16)));
      controller.close();
    },
  });
  const request = new Request("http://localhost/", { method: "POST", body: stream });
  expect((await app.fetch(request)).status).toBe(413);
});

test("逾時回 503、中止 signal，請求 log 記到 503", async () => {
  const statuses: unknown[] = [];
  let received: AbortSignal | undefined;
  const logger: Logger = {
    ...silent,
    info: (_message, fields) => statuses.push(fields?.status),
  };
  const app = createApp({
    logger: silent,
    timeoutMs: 20,
    middleware: [requestLog({ logger })],
    routes: [
      route("GET", "/", (request) => {
        received = request.signal;
        return never();
      }),
    ],
  });
  const response = await app.fetch(new Request("http://localhost/"));
  expect(response.status).toBe(503);
  expect(received?.aborted).toBe(true);
  expect(statuses).toEqual([503]);
});

test("全域 middleware 卡住也會在時限內回應，之後不再執行 handler", async () => {
  let handled = false;
  const gate = Promise.withResolvers<void>();
  const app = createApp({
    logger: silent,
    timeoutMs: 20,
    middleware: [
      async (_request, next) => {
        await gate.promise;
        return await next();
      },
    ],
    routes: [
      route("GET", "/", () => {
        handled = true;
        return new Response();
      }),
    ],
  });
  expect((await app.fetch(new Request("http://localhost/"))).status).toBe(503);
  gate.resolve();
  await Bun.sleep(10);
  expect(handled).toBe(false);
});

test("路由可以用自己的時限", async () => {
  const slow = async () => {
    await Bun.sleep(40);
    return new Response("done");
  };
  const app = createApp({
    logger: silent,
    timeoutMs: 10,
    routes: [route("GET", "/long", { timeoutMs: 1000 }, slow), route("GET", "/short", slow)],
  });
  expect((await app.fetch(new Request("http://localhost/long"))).status).toBe(200);
  expect((await app.fetch(new Request("http://localhost/short"))).status).toBe(503);
});

test("不合理的限制在建立時丟出錯誤", () => {
  for (const timeoutMs of [0, -1, Number.NaN, 2 ** 31]) {
    expect(() => createApp({ routes: [], timeoutMs })).toThrow(RangeError);
  }
  expect(() => createApp({ routes: [route("GET", "/", { maxBodyBytes: -1 }, read)] })).toThrow(
    RangeError,
  );
});

test("回應帶 nosniff，handler 可以覆寫", async () => {
  const app = createApp({
    routes: [
      route("GET", "/", () => new Response("x")),
      route("GET", "/own", () => new Response("x", { headers: { "x-content-type-options": "" } })),
    ],
  });
  const header = async (path: string) =>
    (await app.fetch(new Request(`http://localhost${path}`))).headers.get("x-content-type-options");
  expect(await header("/")).toBe("nosniff");
  expect(await header("/nothing")).toBe("nosniff");
  expect(await header("/own")).toBe("");
});
