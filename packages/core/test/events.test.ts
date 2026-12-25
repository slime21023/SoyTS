import { expect, test } from "bun:test";
import { noConnection } from "../src/app/connection.ts";
import { createApp, events, HttpError, routes, type StandardSchemaV1 } from "../src/index.ts";

const { get } = routes();

/** Keeps only `name`, and fails if it isn't a string. */
const Person: StandardSchemaV1<{ name: string }> = {
  "~standard": {
    version: 1,
    vendor: "test",
    validate: (value) => {
      const { name } = value as { name: unknown };
      return typeof name === "string" ? { value: { name } } : { issues: [{ message: "bad" }] };
    },
  },
};
const People = events({ joined: Person, left: Person }, { heartbeatMs: 20 });

const never = (signal: AbortSignal) =>
  new Promise<never>((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
type Source = Parameters<typeof People.respond>[1];
const respond = (source: Source, signal = new AbortController().signal) =>
  People.respond({ request: new Request("http://localhost/"), signal }, source);
const readerOf = (response: Response) =>
  (response.body as ReadableStream<Uint8Array>)
    .pipeThrough(new TextDecoderStream() as never)
    .getReader() as unknown as ReadableStreamDefaultReader<string>;

test("依 schema 過濾資料，來源結束時正常結束", async () => {
  const response = respond(async function* () {
    const user = { name: "ann\n\nevent: left", passwordHash: "x" };
    yield { event: "joined", id: "7", data: user };
    yield { event: "left", data: { name: "bob" } };
  });
  expect(response.headers.get("content-type")).toBe("text/event-stream");
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.text()).toBe(
    ': open\n\nevent: joined\nid: 7\ndata: {"name":"ann\\n\\nevent: left"}\n\n' +
      'event: left\ndata: {"name":"bob"}\n\n',
  );
});

test("資料不合格、id 有換行、沒有宣告的事件都會中斷，並讓來源清理", async () => {
  const bad = [
    { event: "joined", data: { name: 1 } },
    { event: "joined", id: "1\ndata: x", data: { name: "ann" } },
    { event: "toString", data: { name: "ann" } },
  ];
  for (const item of bad) {
    let cleaned = false;
    const response = respond(async function* () {
      try {
        yield item as never;
      } finally {
        cleaned = true;
      }
    });
    expect(response.text()).rejects.toThrow();
    await Bun.sleep(5);
    expect(cleaned).toBe(true);
  }
});

test("來源丟出的錯誤會中斷串流", async () => {
  const response = respond(async function* () {
    yield { event: "joined", data: { name: "ann" } };
    throw new Error("boom");
  });
  expect(response.text()).rejects.toThrow("boom");
});

test("沒有事件時送出註解，來源只等待一次", async () => {
  let calls = 0;
  const abort = new AbortController();
  const reader = readerOf(
    respond(
      () => ({
        [Symbol.asyncIterator]: () => ({
          next: () => {
            calls++;
            return never(abort.signal);
          },
        }),
      }),
      abort.signal,
    ),
  );
  const received = [];
  for (let i = 0; i < 4; i++) received.push((await reader.read()).value);
  expect(received).toEqual([": open\n\n", ":\n\n", ":\n\n", ":\n\n"]);
  expect(calls).toBe(1);
  // If the source throws because of the abort, that's still a normal end.
  abort.abort();
  expect((await reader.read()).done).toBe(true);
});

test("用戶端沒有讀取時不向來源要資料", async () => {
  let produced = 0;
  const reader = respond(async function* () {
    for (;;) {
      produced++;
      yield { event: "joined", data: { name: "ann" } };
    }
  }).body?.getReader();
  await reader?.read();
  await reader?.read();
  await Bun.sleep(10);
  expect(produced).toBe(1);
  await reader?.cancel();
});

test("HEAD 不會啟動來源", async () => {
  let started = false;
  const app = createApp([
    get("/").handle((c) =>
      // biome-ignore lint/correctness/useYield: only checks whether it runs
      People.respond(c, async function* () {
        started = true;
      }),
    ),
  ]);
  const response = await app.fetch(new Request("http://localhost/", { method: "HEAD" }));
  expect(response.status).toBe(200);
  await Bun.sleep(5);
  expect(started).toBe(false);
});

test("服務開始關閉時只中止 SSE 的 c.signal，已經關閉時立刻結束", async () => {
  const shutdown = new AbortController();
  const signals: AbortSignal[] = [];
  const app = createApp([
    get("/events").handle((c) => {
      signals.push(c.signal);
      // biome-ignore lint/correctness/useYield: waits until the abort
      return People.respond(c, async function* () {
        await never(c.signal);
      });
    }),
    get("/other").handle((c) => {
      signals.push(c.signal);
      return new Response("ok");
    }),
  ]);
  const call = async (path: string) => {
    const connection = { ...noConnection, shutdown: shutdown.signal };
    return app.serve(new Request(`http://localhost${path}`), connection);
  };
  const open = await call("/events");
  await call("/other");
  const text = open.text();
  await Bun.sleep(5);
  shutdown.abort();
  expect(await text).toStartWith(": open\n\n");
  expect(signals.map((signal) => signal.aborted)).toEqual([true, false]);
  expect(await (await call("/events")).text()).toBe(": open\n\n");
});

test("串流開始前的錯誤照常回應", async () => {
  const app = createApp([
    get("/")
      .use(() => {
        throw new HttpError(401);
      })
      .handle((c) => People.respond(c, async function* () {})),
  ]);
  expect((await app.fetch(new Request("http://localhost/"))).status).toBe(401);
});

test("不合法的宣告立刻報錯", () => {
  expect(() => events({ "a\nb": Person })).toThrow("事件名稱不合法");
  expect(() => events({ "": Person })).toThrow("事件名稱不合法");
  expect(() => events({ a: Person }, { heartbeatMs: 0 })).toThrow(RangeError);
});

test("事件名稱與資料的型別要符合宣告", () => {
  const c = { request: new Request("http://localhost/"), signal: new AbortController().signal };
  // @ts-expect-error the event isn't declared
  People.respond(c, async function* () {
    yield { event: "renamed", data: { name: "ann" } };
  });
  // @ts-expect-error the data has the wrong type
  People.respond(c, async function* () {
    yield { event: "joined", data: { name: 1 } };
  });
});

test("宣告了事件的路由只能回傳它的 respond()", async () => {
  const silent = { info() {}, warn() {}, error() {} };
  const Others = events({ left: Person });
  const statusOf = async (route: unknown) =>
    (await createApp([route as never], { logger: silent }).fetch(new Request("http://localhost/")))
      .status;
  const responses = { 200: People, 204: "已經結束" };
  const declare = () => get("/", { responses });

  expect(await statusOf(declare().handle((c) => People.respond(c, async function* () {})))).toBe(
    200,
  );
  expect(await statusOf(declare().handle(() => new Response(null, { status: 204 })))).toBe(204);
  expect(await statusOf(declare().handle(() => new Response("raw")))).toBe(500);
  const wrong = declare().handle((c) => Others.respond(c, async function* () {}));
  expect(await statusOf(wrong)).toBe(500);
  // @ts-expect-error events from another set
  get("/", { responses: { 200: People } }).handle((c) => Others.respond(c, async function* () {}));
  // @ts-expect-error without a status that has only a description, a handler can't create a Response
  get("/", { responses: { 200: People } }).handle(() => new Response("raw"));
  expect(() =>
    createApp([
      get("/", { responses: { 201: People } }).handle((c) =>
        People.respond(c, async function* () {}),
      ),
    ]),
  ).toThrow("只能宣告在 200");
});
