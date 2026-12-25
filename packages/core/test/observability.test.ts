import { expect, test } from "bun:test";
import {
  createApp,
  createJsonLogger,
  HttpError,
  type Logger,
  requestLog,
  routes,
  toProblemResponse,
  ValidationError,
  wrap,
} from "../src/index.ts";

const { get, group } = routes();

type Entry = { message: string; fields: Record<string, unknown> };

function memoryLogger() {
  const entries: Entry[] = [];
  const log = (message: string, fields: Record<string, unknown> = {}) =>
    void entries.push({ message, fields });
  const logger: Logger = { info: log, warn: log, error: log };
  return { entries, logger };
}

const shared = new Response(null, { status: 204 });

function setup() {
  const { entries, logger } = memoryLogger();
  const app = createApp(
    [
      group(
        "/",
        [requestLog({ logger })],
        [
          get("/users/:id").handle((c) => new Response(c.requestId)),
          get("/shared").handle(() => shared),
          get("/forbidden").handle(() => {
            throw new HttpError(403);
          }),
          get("/broken").handle(() => {
            throw new Error("boom");
          }),
        ],
      ),
    ],
    { logger },
  );
  const call = (path: string, init?: RequestInit) =>
    app.fetch(new Request(`http://localhost${path}`, init));
  return { call, entries };
}

test("the handler, response header, and log have the same request ID", async () => {
  const { call, entries } = setup();
  const response = await call("/users/42?token=secret");
  const id = response.headers.get("x-request-id");
  expect(id).toMatch(/^[0-9a-f-]{36}$/);
  expect(await response.text()).toBe(id ?? "");
  expect(entries[0]?.fields).toMatchObject({
    requestId: id,
    method: "GET",
    path: "/users/42",
    route: "/users/:id",
    status: 200,
  });
  expect(JSON.stringify(entries)).not.toContain("secret");
});

test("a valid X-Request-ID is kept, and others are replaced", async () => {
  const { call } = setup();
  const send = async (value: string) =>
    (await call("/users/1", { headers: { "x-request-id": value } })).headers.get("x-request-id");
  expect(await send("trace-1.a:b_c")).toBe("trace-1.a:b_c");
  expect(await send("has space")).not.toBe("has space");
  expect(await send("a".repeat(129))).toHaveLength(36);
});

test("a reused Response doesn't share a request ID", async () => {
  const { call } = setup();
  const [a, b] = await Promise.all([call("/shared"), call("/shared")]);
  expect(a?.headers.get("x-request-id")).not.toBe(b?.headers.get("x-request-id"));
  expect(shared.headers.get("x-request-id")).toBeNull();
});

test("errors have a request ID too, and the log has the status", async () => {
  const { call, entries } = setup();
  for (const [path, status] of [
    ["/forbidden", 403],
    ["/broken?token=secret", 500],
    ["/nothing", 404],
  ] as const) {
    entries.length = 0;
    const response = await call(path);
    expect(response.status).toBe(status);
    expect(response.headers.get("x-request-id")).not.toBeNull();
    expect(entries.find((entry) => entry.message === "Request completed")?.fields.status).toBe(
      status,
    );
    // Only a 5xx adds an error entry, and it doesn't contain the query string.
    expect(entries).toHaveLength(status >= 500 ? 2 : 1);
    expect(entries.map((entry) => entry.fields.path).join()).not.toContain("secret");
  }
});

test("a failure after a disconnect is logged as 499 without an error entry", async () => {
  const { entries, logger } = memoryLogger();
  const client = new AbortController();
  const wait = get("/").handle(
    (c) =>
      new Promise((_, reject) => {
        c.signal.addEventListener("abort", () => reject(c.signal.reason));
        client.abort();
      }),
  );
  const app = createApp([group("/", [requestLog({ logger })], [wait])], { logger });
  await app.fetch(new Request("http://localhost/", { signal: client.signal }));
  expect(entries.map(({ message, fields }) => [message, fields.status])).toEqual([
    ["Request completed", 499],
  ]);
});

test("a disconnect after a timeout is still logged as 503 with an error entry", async () => {
  const { entries, logger } = memoryLogger();
  const client = new AbortController();
  const wait = get("/").handle(
    (c) =>
      new Promise((_, reject) => {
        c.signal.addEventListener("abort", () => {
          client.abort();
          reject(c.signal.reason);
        });
      }),
  );
  const app = createApp([group("/", [requestLog({ logger })], [wait])], { logger, timeoutMs: 20 });
  await app.fetch(new Request("http://localhost/", { signal: client.signal }));
  expect(entries.map(({ message, fields }) => [message, fields.status])).toEqual([
    ["Request completed", 503],
    ["Request failed", undefined],
  ]);
});

test("when a wrap turns an error into a 5xx, the original error is still logged once", async () => {
  const { entries, logger } = memoryLogger();
  const convert = (respond: (error: unknown) => Response) =>
    wrap(async (_c, next) => {
      try {
        return await next();
      } catch (error) {
        return respond(error);
      }
    });
  const boom = new Error("boom");
  const fail = () => {
    throw boom;
  };
  const app = createApp(
    [
      get("/problem").wrap(convert(toProblemResponse)).handle(fail),
      get("/recovered")
        .wrap(convert(() => new Response("fallback")))
        .handle(fail),
      get("/domain")
        .wrap(convert(() => new Response(null, { status: 409 })))
        .handle(fail),
    ],
    { logger },
  );
  const call = async (path: string) =>
    (await app.fetch(new Request(`http://localhost${path}`))).status;

  expect(await call("/problem")).toBe(500);
  expect(entries.map((entry) => entry.fields.error)).toEqual([boom]);
  // An error that was recovered from or turned into a 4xx isn't a server error.
  expect(await call("/recovered")).toBe(200);
  expect(await call("/domain")).toBe(409);
  expect(entries).toHaveLength(1);
});

test("the JSON logger writes one line per entry and expands errors", () => {
  const lines: string[] = [];
  const logger = createJsonLogger({ write: (line) => lines.push(line) });
  logger.error("failed", {
    message: "tries to replace message",
    error: new Error("outer", { cause: new Error("inner") }),
    size: 10n,
  });

  expect(lines).toHaveLength(1);
  expect(lines[0]).not.toContain("\n");
  expect(JSON.parse(lines[0] ?? "")).toMatchObject({
    level: "error",
    message: "failed",
    size: "10",
    error: { name: "Error", message: "outer", cause: { message: "inner" } },
  });
});

test("the JSON logger hides the contents of a ValidationError and never throws", () => {
  const lines: string[] = [];
  const logger = createJsonLogger({ write: (line) => lines.push(line) });
  logger.error("invalid configuration", {
    error: new ValidationError([{ path: ["PASSWORD"], message: "got hunter2" }]),
  });
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  logger.info("circular", circular);

  expect(lines[0]).toContain("PASSWORD");
  expect(lines[0]).not.toContain("hunter2");
  expect(JSON.parse(lines[1] ?? "")).toMatchObject({
    message: "circular",
    logError: "The fields can't be serialized",
  });
});
