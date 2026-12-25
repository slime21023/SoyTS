/**
 * What every adapter has to do. It uses only node:assert and node:net, so that bun test and node
 * --test run the same cases.
 */
import assert from "node:assert/strict";
import { connect } from "node:net";
import {
  type App,
  behindProxy,
  cors,
  createApp,
  events,
  HttpError,
  type Logger,
  routes,
  type StandardSchemaV1,
} from "@soyts/core";
import { runOn, type ServeOptions, type Server } from "@soyts/core/host";
import { fuzzCases } from "./fuzz.ts";
import { socketCases } from "./socket.ts";

export { dial, handshake } from "./socket.ts";

export type CreateServer = (app: App, options: ServeOptions) => Server;

export interface Case {
  name: string;
  /** Set only if a case needs longer than the test runner's default. */
  timeoutMs?: number;
  run(createServer: CreateServer): Promise<void>;
}

const silent: Logger = { info() {}, warn() {}, error() {} };

async function serving(
  createServer: CreateServer,
  app: App,
  use: (server: Server) => Promise<void>,
  options: Partial<ServeOptions> = {},
): Promise<void> {
  const server = createServer(app, { port: 0, logger: silent, ...options });
  await server.start();
  try {
    await use(server);
  } finally {
    await server.stop(AbortSignal.timeout(2000));
  }
}

/**
 * fetch() can't set Host and normalizes the URL, so this sends a raw request. Returns the whole
 * response.
 */
function raw(server: Server, text: string, host = "localhost"): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(Number(server.url.port), host, () => socket.write(text));
    let data = "";
    socket.on("data", (chunk) => {
      data += chunk;
    });
    socket.on("error", reject);
    socket.on("close", () => resolve(data));
  });
}

const request = (line: string, host = "localhost") =>
  `${line} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`;
const statusOf = (response: string) => response.slice(9, 12);

const within = <T>(ms: number, work: Promise<T>): Promise<T | "timeout"> =>
  Promise.race([
    work,
    new Promise<"timeout">((resolve) => setTimeout(resolve, ms, "timeout").unref()),
  ]);

/** A request that never ends by itself. */
function pendingApp(handle: (request: Request) => Promise<Response>) {
  const started = Promise.withResolvers<Request>();
  const app: App = {
    fetch: (incoming) => {
      started.resolve(incoming);
      return handle(incoming);
    },
  };
  return { app, started: started.promise };
}

/** A stream that goes quiet after its first chunk. */
function quietStream(options: { next?: Promise<void>; onCancel?: () => void } = {}) {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      controller.enqueue(encoder.encode("first"));
      if (!options.next) return;
      await options.next;
      controller.enqueue(encoder.encode("second"));
      controller.close();
    },
    cancel: () => options.onCancel?.(),
  });
}

const anything: StandardSchemaV1 = {
  "~standard": { version: 1, vendor: "conformance", validate: (value) => ({ value }) },
};
const Notices = events({ notice: anything as StandardSchemaV1<string> });
const aborted = (signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) resolve();
    else signal.addEventListener("abort", () => resolve(), { once: true });
  });
const { get, post: declarePost, group } = routes();
const limited = createApp(
  [
    declarePost("/", { maxBodyBytes: 1024 })
      .body(anything)
      .handle(() => new Response()),
  ],
  { logger: silent },
);

// Chunked encoding has no Content-Length, so the server finds out halfway that the body is too
// large.
function chunked(chunks: number): ReadableStream<Uint8Array> {
  const chunk = new Uint8Array(64 * 1024).fill(97);
  let sent = 0;
  return new ReadableStream({
    pull(controller) {
      if (sent++ < chunks) controller.enqueue(chunk);
      else controller.close();
    },
  });
}

function post(url: URL, body: string | ReadableStream<Uint8Array>) {
  const init: RequestInit & { duplex: "half" } = {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
    duplex: "half",
  };
  return fetch(url, init);
}

/** Sends the first part of a request. With `hangUp`, it then disconnects. */
function partial(server: Server, text: string, hangUp: boolean): Promise<string> {
  return new Promise((resolve) => {
    const socket = connect(Number(server.url.port), "localhost", () => socket.write(text));
    let data = "";
    const done = () => {
      clearTimeout(timer);
      socket.destroy();
      resolve(data);
    };
    const timer = setTimeout(done, hangUp ? 100 : 1000);
    socket.on("data", (chunk) => {
      data += chunk;
    });
    socket.on("error", done);
    socket.on("close", done);
  });
}

export const cases: readonly Case[] = [
  ...socketCases,
  ...fuzzCases,
  {
    name: "an interrupted or malformed body isn't logged as a server error",
    run: async (createServer) => {
      const logged: unknown[] = [];
      const logger: Logger = { ...silent, error: (message) => void logged.push(message) };
      const read = async (incoming: Request) => new Response(await incoming.arrayBuffer());
      const apps: App[] = [
        { fetch: read },
        createApp([declarePost("/").handle((c) => read(c.request))], { logger }),
      ];
      const head = "POST / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n";
      for (const app of apps) {
        await serving(
          createServer,
          app,
          async (server) => {
            await partial(server, `${head}content-length: 100\r\n\r\nabc`, true);
            await partial(server, `${head}transfer-encoding: chunked\r\n\r\n3\r\nabc\r\n`, true);
            const broken = `${head}transfer-encoding: chunked\r\n\r\nzz\r\nabc\r\n0\r\n\r\n`;
            assert.ok(!statusOf(await partial(server, broken, false)).startsWith("5"));
            await new Promise((resolve) => setTimeout(resolve, 200));
            assert.deepEqual(logged, []);
          },
          { logger },
        );
      }
    },
  },
  {
    name: "passes requests to the app and returns the status, headers, and body",
    run: (createServer) =>
      serving(
        createServer,
        {
          fetch: async (incoming) =>
            new Response(await incoming.text(), {
              status: 201,
              headers: [
                ["set-cookie", "a=1"],
                ["set-cookie", "b=2"],
              ],
            }),
        },
        async (server) => {
          const response = await fetch(server.url, { method: "POST", body: "soy" });
          assert.equal(response.status, 201);
          assert.equal(await response.text(), "soy");
          assert.deepEqual(response.headers.getSetCookie(), ["a=1", "b=2"]);
        },
      ),
  },
  {
    name: "returning the request body directly keeps it complete",
    run: (createServer) =>
      serving(
        createServer,
        { fetch: (incoming) => new Response(incoming.body) },
        async (server) => {
          const sent = "a".repeat(4 * 1024 * 1024);
          const response = await fetch(server.url, { method: "POST", body: sent });
          assert.equal((await response.text()).length, sent.length);
        },
      ),
  },
  {
    name: "form gets complete files, with Unicode names",
    run: (createServer) => {
      const app = createApp([
        declarePost("/", { maxBodyBytes: 8 * 1024 * 1024 })
          .form(anything)
          .handle(async (c) => {
            const { note, file } = c.form as { note: string; file: File };
            const bytes = new Uint8Array(await file.arrayBuffer());
            const intact = bytes.every((byte, i) => byte === i % 251);
            return Response.json([note, file.name, file.type, bytes.length, intact]);
          }),
      ]);
      return serving(createServer, app, async (server) => {
        // Contains every byte, including line breaks and zeros.
        const bytes = Uint8Array.from({ length: 4 * 1024 * 1024 }, (_, i) => i % 251);
        const body = new FormData();
        body.set("note", "備註");
        body.set("file", new File([bytes], "圖片.png", { type: "image/png" }));
        const response = await fetch(server.url, { method: "POST", body });
        assert.deepEqual(await response.json(), [
          "備註",
          "圖片.png",
          "image/png",
          bytes.length,
          true,
        ]);
      });
    },
  },
  {
    name: "form accepts urlencoded, and returns 413 above the limit",
    run: (createServer) => {
      const app = createApp([
        declarePost("/", { maxBodyBytes: 1024 })
          .form(anything)
          .handle((c) => Response.json(c.form)),
      ]);
      return serving(createServer, app, async (server) => {
        const post = (body: URLSearchParams) => fetch(server.url, { method: "POST", body });
        const response = await post(new URLSearchParams("note=備註&many=a+b&many=%26"));
        assert.deepEqual(await response.json(), { note: "備註", many: ["a b", "&"] });
        assert.equal((await post(new URLSearchParams({ a: "a".repeat(2048) }))).status, 413);
      });
    },
  },
  {
    name: "headers joins repeated values, and cookies reads cookies split over several lines",
    run: (createServer) => {
      const app = createApp([
        get("/")
          .headers(anything)
          .cookies(anything)
          .handle((c) => {
            const headers = c.headers as Record<string, string>;
            return Response.json([headers["x-tag"], c.cookies]);
          }),
      ]);
      return serving(createServer, app, async (server) => {
        const lines = ["X-Tag: a", "X-Tag: b", "Cookie: a=1", "Cookie: b=2; c=%26"];
        const text = `GET / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n${lines.join("\r\n")}\r\n\r\n`;
        const response = await raw(server, text);
        assert.ok(response.includes('["a, b",{"a":"1","b":"2","c":"&"}]'), response);
      });
    },
  },
  {
    name: "form tells apart a body that's too large, a malformed one, and a disconnect",
    run: async (createServer) => {
      const logged: unknown[] = [];
      const logger: Logger = { ...silent, error: (message) => void logged.push(message) };
      const app = createApp(
        [
          declarePost("/", { maxBodyBytes: 1024 })
            .form(anything)
            .handle(() => new Response()),
        ],
        { logger },
      );
      await serving(createServer, app, async (server) => {
        const status = async (body: string | ReadableStream<Uint8Array>) => {
          const init: RequestInit & { duplex: "half" } = {
            method: "POST",
            headers: { "content-type": "multipart/form-data; boundary=X" },
            body,
            duplex: "half",
          };
          return (await fetch(server.url, init)).status;
        };
        assert.equal(await status("a".repeat(2048)), 413);
        assert.equal(await status(chunked(1)), 413);
        assert.equal(await status("not multipart"), 400);
        const head =
          "POST / HTTP/1.1\r\nHost: localhost\r\nContent-Type: multipart/form-data; boundary=X\r\n";
        await partial(server, `${head}content-length: 100\r\n\r\n--X\r\n`, true);
        await new Promise((resolve) => setTimeout(resolve, 100));
        assert.deepEqual(logged, []);
      });
    },
  },
  {
    name: "only the app limits the size of the body",
    run: (createServer) => {
      const app = createApp([
        declarePost("/", { maxBodyBytes: Number.POSITIVE_INFINITY }).handle(() => new Response()),
      ]);
      return serving(createServer, app, async (server) => {
        // Only declares the length, without sending 1 GB.
        const head = "POST / HTTP/1.1\r\nHost: localhost\r\nContent-Length: 1000000000\r\n\r\n";
        assert.equal(statusOf(await partial(server, head, false)), "200");
      });
    },
  },
  {
    name: "reading url before start throws, and stopping twice doesn't",
    run: async (createServer) => {
      const server = createServer({ fetch: () => new Response() }, { port: 0 });
      assert.throws(() => server.url, /hasn't started/);
      await server.start();
      await server.stop();
      await server.stop();
    },
  },
  {
    name: "start fails if the port is in use",
    run: (createServer) =>
      serving(createServer, { fetch: () => new Response() }, async (first) => {
        const second = createServer(first as unknown as App, { port: Number(first.url.port) });
        try {
          await assert.rejects(second.start());
        } finally {
          await second.stop();
        }
      }),
  },
  {
    name: "hostname restricts the address to listen on",
    run: (createServer) =>
      serving(
        createServer,
        { fetch: () => new Response("ok") },
        async (server) => {
          assert.equal(server.url.hostname, "127.0.0.1");
          assert.equal(await (await fetch(server.url)).text(), "ok");
          await assert.rejects(raw(server, request("GET /"), "::1"));
        },
        { hostname: "127.0.0.1" },
      ),
  },
  {
    name: "provides the client's address, also through createApp",
    run: (createServer) => {
      const app = createApp([get("/").handle((c) => new Response(c.clientAddress))]);
      return serving(
        createServer,
        app,
        async (server) => {
          const response = await fetch(server.url, { headers: { "x-forwarded-for": "1.2.3.4" } });
          assert.equal(await response.text(), "127.0.0.1");
        },
        { hostname: "127.0.0.1" },
      );
    },
  },
  {
    name: "behindProxy restores the client's address and protocol, and the body still works",
    run: (createServer) => {
      const app = createApp([
        declarePost("/").handle(async (c) =>
          Response.json([c.clientAddress, c.request.url, await c.request.text()]),
        ),
        declarePost("/unread").handle(() => new Response("ok")),
      ]);
      const headers = { "x-forwarded-for": "6.6.6.6, 203.0.113.7", "x-forwarded-proto": "https" };
      return serving(createServer, behindProxy(app, { hops: 1 }), async (server) => {
        const init = { method: "POST", headers };
        const response = await fetch(server.url, { ...init, body: "hello" });
        const url = server.url.href.replace("http:", "https:");
        assert.deepEqual(await response.json(), ["203.0.113.7", url, "hello"]);
        // An unread body must not hold up stopping.
        const unread = await fetch(new URL("/unread", server.url), {
          ...init,
          body: new Uint8Array(900_000),
        });
        assert.equal(await unread.text(), "ok");
        assert.notEqual(await within(1000, server.stop()), "timeout");
      });
    },
  },
  {
    name: "guards don't reject preflight requests, and rejected requests have CORS headers",
    run: (createServer) => {
      const origin = "https://app.test";
      const denied = () => {
        throw new HttpError(401);
      };
      const app = createApp([
        group("/", [cors({ origins: [origin] })], [group("/private", [denied], [])]),
      ]);
      return serving(createServer, app, async (server) => {
        const url = new URL("/private", server.url);
        const preflight = await fetch(url, {
          method: "OPTIONS",
          headers: { origin, "access-control-request-method": "PUT" },
        });
        assert.equal(preflight.status, 204);
        assert.equal(preflight.headers.get("access-control-allow-origin"), origin);
        assert.equal(preflight.headers.get("access-control-allow-methods"), "PUT");
        const response = await fetch(url, { headers: { origin } });
        assert.equal(response.status, 401);
        assert.equal(response.headers.get("access-control-allow-origin"), origin);
      });
    },
  },
  {
    name: "an error in the app returns a 500 without details and goes to the given logger",
    run: async (createServer) => {
      const logged: string[] = [];
      const logger: Logger = { ...silent, error: (message) => void logged.push(message) };
      const app: App = {
        fetch: () => {
          throw new Error("secret");
        },
      };
      await serving(
        createServer,
        app,
        async (server) => {
          const response = await fetch(server.url);
          assert.equal(response.status, 500);
          assert.ok(!(await response.text()).includes("secret"));
          assert.equal(logged.length, 1);
        },
        { logger },
      );
    },
  },
  {
    name: "an unsupported method gets a 501",
    run: (createServer) =>
      serving(createServer, { fetch: () => new Response() }, async (server) => {
        assert.equal(statusOf(await raw(server, request("TRACE /"))), "501");
      }),
  },
  {
    name: "Host can't change the path that the app sees",
    run: async (createServer) => {
      const seen: string[] = [];
      const app: App = {
        fetch: (incoming) => {
          seen.push(new URL(incoming.url).pathname);
          return new Response();
        },
      };
      await serving(createServer, app, async (server) => {
        for (const host of ["x/admin#", "x/admin?", "a@b", "bad host", "x:99999", ""]) {
          const status = statusOf(await raw(server, request("GET /public", host)));
          assert.deepEqual([host, status], [host, "400"]);
        }
        for (const host of ["localhost", "example.com:8080", "[::1]:80"]) {
          const status = statusOf(await raw(server, request("GET /public", host)));
          assert.deepEqual([host, status], [host, "200"]);
        }
        assert.deepEqual(seen, ["/public", "/public", "/public"]);
      });
    },
  },
  {
    name: "small responses have Content-Length, and the first chunk of a stream is sent at once",
    run: (createServer) => {
      const finish = Promise.withResolvers<void>();
      const app = createApp([
        get("/small").handle(() => new Response("soy")),
        get("/stream").handle(
          () =>
            new Response(
              new ReadableStream({
                async start(controller) {
                  controller.enqueue(new TextEncoder().encode("first"));
                  await finish.promise;
                  controller.enqueue(new TextEncoder().encode("second"));
                  controller.close();
                },
              }),
            ),
        ),
      ]);
      return serving(createServer, app, async (server) => {
        const small = await fetch(new URL("/small", server.url));
        assert.equal(small.headers.get("content-length"), "3");
        assert.equal(await small.text(), "soy");

        const reading = fetch(new URL("/stream", server.url)).then(async (response) => {
          const reader = (response.body as ReadableStream<Uint8Array>).getReader();
          return { reader, first: await reader.read() };
        });
        const received = await within(1000, reading);
        finish.resolve();
        assert.ok(received !== "timeout");
        const decoder = new TextDecoder();
        assert.equal(decoder.decode(received.first.value), "first");
        assert.equal(decoder.decode((await received.reader.read()).value), "second");
        assert.equal((await received.reader.read()).done, true);
      });
    },
  },
  {
    // Longer than common idle timeouts of about 10 seconds.
    name: "a stream that's quiet for 15 seconds isn't disconnected",
    timeoutMs: 30_000,
    run: (createServer) => {
      const app = createApp([
        get("/").handle(() => {
          const next = new Promise<void>((resolve) => setTimeout(resolve, 15_000));
          return new Response(quietStream({ next }));
        }),
      ]);
      return serving(createServer, app, async (server) => {
        assert.equal(await (await fetch(server.url)).text(), "firstsecond");
      });
    },
  },
  {
    name: "a disconnect during a stream stops the source and aborts c.signal",
    run: async (createServer) => {
      // One waits for the next chunk. The other is stuck because the client isn't reading.
      for (const endless of [false, true]) {
        const cancelled = Promise.withResolvers<void>();
        const aborted = Promise.withResolvers<void>();
        const app = createApp([
          get("/").handle((c) => {
            c.signal.addEventListener("abort", () => aborted.resolve());
            return new Response(
              new ReadableStream({
                start: (controller) => controller.enqueue(new Uint8Array(1024)),
                pull(controller) {
                  if (endless) controller.enqueue(new Uint8Array(64 * 1024));
                },
                cancel: () => cancelled.resolve(),
              }),
            );
          }),
        ]);
        await serving(createServer, app, async (server) => {
          const client = new AbortController();
          await fetch(server.url, { signal: client.signal });
          await new Promise((resolve) => setTimeout(resolve, 50));
          client.abort();
          const stopped = Promise.all([cancelled.promise, aborted.promise]);
          assert.notEqual(await within(1000, stopped), "timeout");
        });
      }
    },
  },
  {
    name: "an error in the middle of a stream isn't taken for a normal end",
    run: (createServer) => {
      const app: App = {
        fetch: () =>
          new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new TextEncoder().encode("part"));
                setTimeout(() => controller.error(new Error("boom")), 30);
              },
            }),
          ),
      };
      return serving(createServer, app, async (server) => {
        // Some runtimes reset the connection, which isn't a normal end either.
        const response = await raw(server, request("GET /")).catch(() => "");
        assert.ok(!response.endsWith("0\r\n\r\n"));
      });
    },
  },
  {
    name: "a disconnect aborts request.signal",
    run: async (createServer) => {
      const { app, started } = pendingApp(() => new Promise<Response>(() => {}));
      await serving(createServer, app, async (server) => {
        const client = new AbortController();
        const pending = fetch(server.url, { signal: client.signal }).catch(() => "aborted");
        const { signal } = await started;
        const aborted = new Promise((resolve) => signal.addEventListener("abort", resolve));
        client.abort();
        assert.notEqual(await within(1000, aborted), "timeout");
        await pending;
      });
    },
  },
  {
    name: "createApp doesn't log a failure caused by a disconnect as a server error",
    run: async (createServer) => {
      const logged: unknown[] = [];
      const logger: Logger = { ...silent, error: (message) => void logged.push(message) };
      const started = Promise.withResolvers<void>();
      const failed = Promise.withResolvers<void>();
      const app = createApp(
        [
          get("/").handle(
            (c) =>
              new Promise((_, reject) => {
                c.signal.addEventListener("abort", () => {
                  reject(c.signal.reason);
                  failed.resolve();
                });
                started.resolve();
              }),
          ),
        ],
        { logger },
      );
      await serving(
        createServer,
        app,
        async (server) => {
          const client = new AbortController();
          const pending = fetch(server.url, { signal: client.signal }).catch(() => "aborted");
          await started.promise;
          client.abort();
          assert.notEqual(await within(1000, failed.promise), "timeout");
          await pending;
          await new Promise((resolve) => setTimeout(resolve, 50));
          assert.deepEqual(logged, []);
        },
        { logger },
      );
    },
  },
  {
    name: "the client gets a 413 if the body is too large",
    run: (createServer) =>
      serving(createServer, limited, async (server) => {
        for (const body of ["a".repeat(2048), chunked(1), chunked(64)]) {
          assert.equal((await post(server.url, body)).status, 413);
        }
      }),
  },
  {
    // If an unread body kept the connection busy, stop() would wait forever.
    name: "an unread body doesn't hold up stopping",
    run: (createServer) =>
      serving(createServer, limited, async (server) => {
        for (const path of ["/", "/nothing"]) {
          const response = await post(new URL(path, server.url), "a".repeat(8 * 1024 * 1024));
          await response.text();
        }
        assert.notEqual(await within(1000, server.stop(AbortSignal.timeout(3000))), "timeout");
      }),
  },
  {
    // The connection becomes idle after the request. Stopping must not wait for the keep-alive
    // timeout.
    name: "stop finishes as soon as the running request does",
    run: async (createServer) => {
      const gate = Promise.withResolvers<void>();
      const { app, started } = pendingApp(async () => {
        await gate.promise;
        return new Response("done");
      });
      await serving(createServer, app, async (server) => {
        const pending = fetch(server.url).then((response) => response.text());
        await started;
        const stopping = server.stop(AbortSignal.timeout(10_000));
        setTimeout(() => gate.resolve(), 100);
        assert.notEqual(await within(1000, stopping), "timeout");
        assert.equal(await pending, "done");
      });
    },
  },
  {
    name: "a stop timeout interrupts a stuck request",
    run: async (createServer) => {
      const { app, started } = pendingApp(() => new Promise<Response>(() => {}));
      await serving(createServer, app, async (server) => {
        const pending = fetch(server.url).then(
          () => "responded",
          () => "aborted",
        );
        await started;
        await server.stop(AbortSignal.timeout(50));
        assert.equal(await pending, "aborted");
      });
    },
  },
  {
    name: "SSE sends headers at once, and a disconnect stops the source",
    run: async (createServer) => {
      const stopped = Promise.withResolvers<void>();
      const app = createApp([
        get("/").handle((c) =>
          Notices.respond(c, async function* () {
            try {
              await aborted(c.signal);
              yield { event: "notice", data: "too late" };
            } finally {
              stopped.resolve();
            }
          }),
        ),
      ]);
      await serving(createServer, app, async (server) => {
        const client = new AbortController();
        const response = await within(1000, fetch(server.url, { signal: client.signal }));
        assert.ok(response !== "timeout");
        assert.equal(response.headers.get("content-type"), "text/event-stream");
        const reader = (response.body as ReadableStream<Uint8Array>).getReader();
        assert.equal(new TextDecoder().decode((await reader.read()).value), ": open\n\n");
        client.abort();
        assert.notEqual(await within(1000, stopped.promise), "timeout");
      });
    },
  },
  {
    name: "an error in the middle of SSE is logged once, and one caused by a disconnect isn't",
    run: async (createServer) => {
      const logged: [string, unknown][] = [];
      const logger: Logger = {
        ...silent,
        error: (message, fields) => void logged.push([message, fields]),
      };
      const boom = new Error("boom");
      const stopped = Promise.withResolvers<void>();
      const app = createApp(
        [
          get("/broken").handle((c) =>
            Notices.respond(c, async function* () {
              yield { event: "notice", data: "hi" };
              throw boom;
            }),
          ),
          get("/left").handle((c) =>
            Notices.respond(c, async function* () {
              yield { event: "notice", data: "hi" };
              await aborted(c.signal);
              stopped.resolve();
              throw boom;
            }),
          ),
        ],
        { logger },
      );
      // The adapter uses the same logger, which shows whether an error is logged twice.
      await serving(
        createServer,
        app,
        async (server) => {
          const client = new AbortController();
          const left = await fetch(new URL("/left", server.url), { signal: client.signal });
          await (left.body as ReadableStream<Uint8Array>).getReader().read();
          client.abort();
          assert.notEqual(await within(1000, stopped.promise), "timeout");

          const headers = { "x-request-id": "sse-1" };
          const url = new URL("/broken?token=secret", server.url);
          await assert.rejects(fetch(url, { headers }).then((response) => response.text()));
          await new Promise((resolve) => setTimeout(resolve, 50));
          const fields = { error: boom, requestId: "sse-1", method: "GET", path: "/broken" };
          assert.deepEqual(logged, [["Failed to send response", fields]]);
        },
        { logger },
      );
    },
  },
  {
    name: "SSE ends normally as soon as shutdown starts, and downloads still finish",
    run: async (createServer) => {
      const finish = Promise.withResolvers<void>();
      const app = createApp([
        get("/events").handle((c) =>
          Notices.respond(c, async function* () {
            yield { event: "notice", id: "1", data: "hi" };
            await aborted(c.signal);
          }),
        ),
        get("/download").handle(() => new Response(quietStream({ next: finish.promise }))),
      ]);
      // It has to arrive through behindProxy too.
      const proxied = behindProxy(app, { hops: 1 });
      const headers = { "x-forwarded-for": "203.0.113.7", "x-forwarded-proto": "https" };
      await serving(createServer, proxied, async (server) => {
        const [sse, download] = await Promise.all(
          ["/events", "/download"].map((path) => fetch(new URL(path, server.url), { headers })),
        );
        // Wait until the event has been sent, so that the source is waiting.
        await new Promise((resolve) => setTimeout(resolve, 100));
        const stopping = server.stop();
        const text = await within(1000, (sse as Response).text());
        assert.equal(text, ': open\n\nevent: notice\nid: 1\ndata: "hi"\n\n');
        finish.resolve();
        assert.equal(await (download as Response).text(), "firstsecond");
        assert.notEqual(await within(1000, stopping), "timeout");
      });
    },
  },
  {
    name: "run cuts endless streams at shutdown, stops their source, and exits with 0",
    run: async (createServer) => {
      const cancelled = Promise.withResolvers<void>();
      const aborted = Promise.withResolvers<void>();
      const exited = Promise.withResolvers<number>();
      let partStopped = false;
      let signal = () => {};
      let server: Server | undefined;
      const app = createApp([
        get("/").handle((c) => {
          c.signal.addEventListener("abort", () => aborted.resolve());
          return new Response(quietStream({ onCancel: cancelled.resolve }));
        }),
      ]);
      const part = {
        stop: async () => {
          // Parts that need time to clean up must still be able to stop.
          await new Promise((resolve) => setTimeout(resolve, 50));
          partStopped = true;
        },
      };
      await runOn(
        {
          env: {},
          createServer: (given, options) => {
            server = createServer(given, options);
            return server;
          },
          onSignal: (listener) => {
            signal = listener;
          },
          exit: exited.resolve,
        },
        () => ({ app, port: 0, parts: [part], shutdownTimeoutMs: 1000 }),
        { logger: silent },
      );
      const response = await fetch((server as Server).url);
      const reader = (response.body as ReadableStream<Uint8Array>).getReader();
      await reader.read();
      const rest = reader.read().catch(() => "aborted");
      signal();
      assert.equal(await within(3000, exited.promise), 0);
      assert.equal(partStopped, true);
      const stopped = Promise.all([cancelled.promise, aborted.promise, rest]);
      assert.notEqual(await within(1000, stopped), "timeout");
    },
  },
];
