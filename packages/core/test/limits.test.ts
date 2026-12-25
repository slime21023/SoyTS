import { expect, test } from "bun:test";
import { createApp, type Logger, requestLog, routes, wrap } from "../src/index.ts";

const { get, post: declarePost, group } = routes();
const silent: Logger = { info() {}, warn() {}, error() {} };
const read = async (request: Request) => new Response(await request.text());
const never = () => new Promise<Response>(() => {});

const post = (app: ReturnType<typeof createApp>, path: string, size: number) =>
  app.fetch(new Request(`http://localhost${path}`, { method: "POST", body: "a".repeat(size) }));

test("the body limit is 1 MiB by default, and a route can raise it", async () => {
  const app = createApp([
    declarePost("/").handle((c) => read(c.request)),
    declarePost("/upload", { maxBodyBytes: 2 * 1024 * 1024 }).handle((c) => read(c.request)),
  ]);
  expect((await post(app, "/", 1024 * 1024)).status).toBe(200);
  expect((await post(app, "/", 1024 * 1024 + 1)).status).toBe(413);
  expect((await post(app, "/upload", 2 * 1024 * 1024)).status).toBe(200);
});

test("a handler that reads the stream itself has the same limit", async () => {
  const app = createApp([declarePost("/").handle((c) => read(c.request))], { maxBodyBytes: 8 });
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("a".repeat(16)));
      controller.close();
    },
  });
  const request = new Request("http://localhost/", { method: "POST", body: stream });
  expect((await app.fetch(request)).status).toBe(413);
});

test("a timeout returns a 503, aborts the signal, and is logged as 503", async () => {
  const statuses: unknown[] = [];
  let received: AbortSignal | undefined;
  const logger: Logger = {
    ...silent,
    info: (_message, fields) => statuses.push(fields?.status),
  };
  const app = createApp(
    [
      group(
        "/",
        [requestLog({ logger })],
        [
          get("/").handle((c) => {
            received = c.signal;
            return never();
          }),
        ],
      ),
    ],
    { logger: silent, timeoutMs: 20 },
  );
  const response = await app.fetch(new Request("http://localhost/"));
  expect(response.status).toBe(503);
  expect(received?.aborted).toBe(true);
  expect(statuses).toEqual([503]);
});

test("a stuck wrap still gets a response in time, and the handler doesn't run afterwards", async () => {
  let handled = false;
  const gate = Promise.withResolvers<void>();
  const slowWrap = wrap(async (_c, next) => {
    await gate.promise;
    return await next();
  });
  const app = createApp(
    [
      get("/")
        .wrap(slowWrap)
        .handle(() => {
          handled = true;
          return new Response();
        }),
    ],
    { logger: silent, timeoutMs: 20 },
  );
  expect((await app.fetch(new Request("http://localhost/"))).status).toBe(503);
  gate.resolve();
  await Bun.sleep(10);
  expect(handled).toBe(false);
});

test("a route can have its own time limit", async () => {
  const slow = async () => {
    await Bun.sleep(40);
    return new Response("done");
  };
  const app = createApp(
    [get("/long", { timeoutMs: 1000 }).handle(slow), get("/short").handle(slow)],
    { logger: silent, timeoutMs: 10 },
  );
  expect((await app.fetch(new Request("http://localhost/long"))).status).toBe(200);
  expect((await app.fetch(new Request("http://localhost/short"))).status).toBe(503);
});

test("invalid limits throw at creation", () => {
  for (const timeoutMs of [0, -1, Number.NaN, 2 ** 31]) {
    expect(() => createApp([], { timeoutMs })).toThrow(RangeError);
  }
  expect(() => createApp([get("/", { maxBodyBytes: -1 }).handle((c) => read(c.request))])).toThrow(
    RangeError,
  );
});

test("responses have nosniff, and a handler can override it", async () => {
  const app = createApp([
    get("/").handle(() => new Response("x")),
    get("/own").handle(() => new Response("x", { headers: { "x-content-type-options": "" } })),
  ]);
  const header = async (path: string) =>
    (await app.fetch(new Request(`http://localhost${path}`))).headers.get("x-content-type-options");
  expect(await header("/")).toBe("nosniff");
  expect(await header("/nothing")).toBe("nosniff");
  expect(await header("/own")).toBe("");
});
