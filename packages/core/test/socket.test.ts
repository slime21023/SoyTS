import { expect, test } from "bun:test";
import { noConnection } from "../src/app/connection.ts";
import type { Transport, Upgrade } from "../src/host.ts";
import {
  type Base,
  type Context,
  createApp,
  GuardBypassError,
  HttpError,
  requestLog,
  routes,
  type Socket,
  type StandardSchemaV1,
  validate,
  wrap,
} from "../src/index.ts";
import { openapi } from "../src/openapi.ts";
import { connect, send } from "../src/testing.ts";

const { get, socket, group } = routes();
const requireUser = (_c: { request: Request }) => ({ user: { id: "u1" } });
type SignedIn = Context<Base, [typeof requireUser]>;

/** A logger that collects its entries. */
function recorder() {
  const errors: string[] = [];
  const logger = { info() {}, warn() {}, error: (message: string) => void errors.push(message) };
  return { errors, options: { logger } };
}
const echo = socket("/").handle(async (c) => {
  for await (const message of c.socket) await c.socket.send(message);
});
const statusOf = (work: Promise<unknown>) =>
  work.then(
    () => 101,
    (error) => (error.cause as Response).status,
  );

test("a handler gets the guard's data and parameters, and messages in order", async () => {
  const room = routes<SignedIn>()
    .socket("/rooms/:id")
    .handle(async (c) => {
      await c.socket.send(`${c.user.id} ${c.params.id}`);
      for await (const message of c.socket) await c.socket.send(message);
    });
  const client = await connect(room, { given: { user: { id: "ann" } }, params: { id: "7" } });
  client.send("a");
  client.send(new Uint8Array([1, 2]));
  expect(await client.receive()).toBe("ann 7");
  expect(await client.receive()).toBe("a");
  expect(await client.receive()).toEqual(new Uint8Array([1, 2]));
  client.close();
  expect(await client.receive()).toBeUndefined();
});

test("headers and cookies are validated before connecting, and invalid ones reject the connection", async () => {
  const requires = <K extends string>(name: K): StandardSchemaV1<Record<K, string>> => ({
    "~standard": {
      version: 1,
      vendor: "test",
      validate: (value) =>
        name in (value as object)
          ? { value: value as Record<K, string> }
          : { issues: [{ message: "required", path: [name] }] },
    },
  });
  const route = socket("/")
    .headers(requires("x-tenant"))
    .cookies(requires("sid"))
    .handle((c) => c.socket.send(`${c.headers["x-tenant"]} ${c.cookies.sid}`));
  const client = await connect(route, { headers: { "x-tenant": "soy", cookie: "sid=1" } });
  expect(await client.receive()).toBe("soy 1");
  expect(await statusOf(connect(route, { headers: { "x-tenant": "soy" } }))).toBe(422);
  expect(await statusOf(connect(route, { headers: { cookie: "sid=1" } }))).toBe(422);
});

test("the connection closes when the handler returns or calls close", async () => {
  expect(await (await connect(socket("/").handle(() => {}))).closed).toBe(1000);
  const custom = socket("/").handle((c) => c.socket.close(4001, "bye"));
  expect(await (await connect(custom)).closed).toBe(4001);
});

test("an invalid close code or reason throws", async () => {
  const errors: unknown[] = [];
  const route = socket("/").handle((c) => {
    for (const args of [
      [1001, ""],
      [1005, ""],
      [5000, ""],
      [1000, "字".repeat(42)],
    ] as const) {
      try {
        c.socket.close(args[0], args[1]);
      } catch (error) {
        errors.push(error);
      }
    }
  });
  await (await connect(route)).closed;
  expect(errors.map((error) => error instanceof RangeError)).toEqual([true, true, true, true]);
});

test("a handler error is logged and closes with 1011, and an invalid message closes with 1008 without a log entry", async () => {
  const never: StandardSchemaV1<string> = {
    "~standard": { version: 1, vendor: "test", validate: () => ({ issues: [{ message: "bad" }] }) },
  };
  const cases = [
    [new Error("boom"), 1011, 1],
    [new HttpError(500), 1011, 1],
    [new HttpError(403), 1008, 0],
    [undefined, 1008, 0],
  ] as const;
  for (const [error, code, logged] of cases) {
    const { errors, options } = recorder();
    const route = socket("/").handle(async () => {
      if (error) throw error;
      await validate(never, "x");
    });
    expect(await (await connect(route, {}, options)).closed).toBe(code);
    expect(errors).toHaveLength(logged);
  }
});

test("a disconnect ends the loop and aborts c.signal, and failures it causes aren't logged", async () => {
  const { errors, options } = recorder();
  const finished = Promise.withResolvers<boolean>();
  const route = socket("/").handle(async (c) => {
    for await (const _ of c.socket);
    finished.resolve(c.signal.aborted);
    // Sending after the connection has ended doesn't throw.
    await c.socket.send("late");
    c.signal.throwIfAborted();
  });
  const client = await connect(route, {}, options);
  client.close();
  expect(await finished.promise).toBe(true);
  await Bun.sleep(5);
  expect(errors).toEqual([]);
});

test("a handler that keeps sending doesn't block the process", async () => {
  let sent = 0;
  const route = socket("/").handle(async (c) => {
    while (sent < 20) {
      await c.socket.send("x");
      if (c.signal.aborted) sent++;
    }
  });
  const client = await connect(route);
  await client.receive();
  // If the loop never yielded to the event loop, this timer would never fire.
  setTimeout(() => client.close(), 1);
  await client.closed;
  await Bun.sleep(50);
  expect(sent).toBe(20);
}, 5000);

test("message size is measured in bytes, and a message that's too large closes with 1009", async () => {
  const route = socket("/", { maxMessageBytes: 9 }).handle(async (c) => {
    for await (const message of c.socket) await c.socket.send(message);
  });
  for (const [message, ok] of [
    ["123456789", true],
    ["字字字", true],
    ["字字字1", false],
    ["1234567890", false],
    [new Uint8Array(9), true],
    [new Uint8Array(10), false],
  ] as const) {
    const client = await connect(route);
    client.send(message);
    if (ok) expect(await client.receive()).toEqual(message);
    else expect(await client.closed).toBe(1009);
  }
});

const handshake = {
  upgrade: "websocket",
  "sec-websocket-version": "13",
  "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
};

test("receiving pauses while the handler is behind, and platforms that can't pause close the connection", async () => {
  for (const canPause of [true, false]) {
    const calls: string[] = [];
    const proceed = Promise.withResolvers<void>();
    const received: number[] = [];
    const app = createApp([
      socket("/", { maxMessageBytes: 10 }).handle(async (c) => {
        await proceed.promise;
        for await (const message of c.socket) received.push(message.length);
      }),
    ]);
    const request = new Request("http://localhost/", { headers: handshake });
    let deliver = (_message: string) => {};
    const upgrade: Upgrade = (accept) => {
      const transport: Transport = {
        send: () => undefined,
        close: (code) => void calls.push(`close ${code}`),
        ...(canPause && {
          pause: () => void calls.push("pause"),
          resume: () => void calls.push("resume"),
        }),
      };
      deliver = accept.open(transport).message;
      return new Response(null);
    };
    await app.serve(request, { ...noConnection, upgrade });
    for (let i = 0; i < 5; i++) deliver("123456789");
    expect(calls).toEqual([canPause ? "pause" : "close 1008"]);
    proceed.resolve();
    await Bun.sleep(5);
    if (!canPause) continue;
    expect(calls).toEqual(["pause", "resume"]);
    expect(received).toEqual([9, 9, 9, 9, 9]);
  }
});

test("a step can reject the connection, and a wrap sees the status 101", async () => {
  const seen: number[] = [];
  const record = wrap(async (_c, next) => {
    const response = await next();
    seen.push(response.status);
    return response;
  });
  const denied = socket("/")
    .use(() => {
      throw new HttpError(401);
    })
    .handle(() => {});
  expect(await statusOf(connect(denied))).toBe(401);

  const app = createApp([
    group("/", [record, requestLog({ logger: recorder().options.logger })], [echo]),
  ]);
  const request = new Request("http://localhost/", { headers: handshake });
  let requestId: string | null = null;
  const upgrade: Upgrade = ({ headers }) => {
    requestId = headers.get("x-request-id");
    return new Response("upgraded");
  };
  expect(await (await app.serve(request, { ...noConnection, upgrade })).text()).toBe("upgraded");
  expect(seen).toEqual([101]);
  expect(requestId).toBeTruthy();
});

test("an invalid handshake is rejected", async () => {
  const plain = await send(echo);
  expect([plain.status, plain.headers.get("upgrade")]).toEqual([426, "websocket"]);
  const old = await send(echo, { headers: { ...handshake, "sec-websocket-version": "8" } });
  expect([old.status, old.headers.get("sec-websocket-version")]).toEqual([426, "13"]);
  const key = await send(echo, { headers: { ...handshake, "sec-websocket-key": "x" } });
  expect(key.status).toBe(400);
  // Without support from an adapter, it doesn't pretend to succeed.
  const { options } = recorder();
  expect((await send(echo, { headers: handshake }, options)).status).toBe(501);
});

test("accepts only the same host and listed websites", async () => {
  const from = (origin: string, origins?: "*" | string[]) =>
    statusOf(
      connect(
        socket("/", origins ? { origins } : {}).handle(() => {}),
        { headers: { origin } },
      ),
    );
  expect(await from("http://localhost")).toBe(101);
  // Behind a TLS proxy, the service sees http.
  expect(await from("https://localhost")).toBe(101);
  expect(await from("http://localhost:8080")).toBe(403);
  expect(await from("https://evil.test")).toBe(403);
  expect(await from("null")).toBe(403);
  expect(await from("https://app.test", ["https://app.test"])).toBe(101);
  expect(await from("https://evil.test", ["https://app.test"])).toBe(403);
  expect(await from("null", "*")).toBe(101);
  expect(() => socket("/", { origins: ["app.test"] })).toThrow("Invalid socket origin");
  expect(() => socket("/", { origins: "https://a.test" as never })).toThrow("must be an array");
  expect(() => socket("/", { maxMessageBytes: 2 ** 25 })).toThrow(RangeError);
});

test("shutdown ends the loop, and the connection closes with 1001 after the handler cleans up", async () => {
  const shutdown = new AbortController();
  const closed = Promise.withResolvers<[number, string[]]>();
  const steps: string[] = [];
  const app = createApp([
    socket("/").handle(async (c) => {
      for await (const _ of c.socket);
      steps.push(`aborted ${c.signal.aborted}`);
      await c.socket.send("bye");
    }),
  ]);
  const request = new Request("http://localhost/", { headers: handshake });
  const upgrade: Upgrade = (accept) => {
    accept.open({
      send: (message) => void steps.push(String(message)) as undefined,
      close: (code) => closed.resolve([code, steps]),
    });
    return new Response(null);
  };
  await app.serve(request, { ...noConnection, shutdown: shutdown.signal, upgrade });
  await Bun.sleep(1);
  shutdown.abort();
  expect(await closed.promise).toEqual([1001, ["aborted true", "bye"]]);
});

test("timeoutMs limits only the handshake, not the connection", async () => {
  const route = socket("/", { timeoutMs: 20 }).handle(async (c) => {
    for await (const message of c.socket) await c.socket.send(message);
  });
  const client = await connect(route);
  await Bun.sleep(50);
  client.send("still here");
  expect(await client.receive()).toBe("still here");
  client.close();

  const slow = socket("/", { timeoutMs: 10 })
    .use(() => new Promise<void>(() => {}))
    .handle(() => {});
  expect(await statusOf(connect(slow, {}, recorder().options))).toBe(503);
});

test("is audited and checked for conflicts like other routes, and left out of the document", () => {
  const guard = () => {};
  expect(() =>
    createApp([group("/admin", [guard], []), socket("/:any/live").handle(() => {})]),
  ).toThrow(GuardBypassError);
  expect(() => createApp([get("/").handle(() => new Response()), echo])).toThrow();
  const document = openapi(createApp([echo]), { info: { title: "t", version: "1" } });
  expect(document.paths).toEqual({});
});

test("types: outer groups must provide the guard's data, and socket has no body or wrap", () => {
  const { socket: signedIn } = routes<SignedIn>();
  const route = signedIn("/x").handle((c) => c.socket.send(c.user.id));
  // @ts-expect-error no outer group provides user
  createApp([route]);
  createApp([group("/", [requireUser], [route])]);
  // @ts-expect-error given is missing
  void (() => connect(route));
  // @ts-expect-error WebSocket has no body
  expect(socket("/").body).toBeUndefined();
  // @ts-expect-error a wrap can't cover the whole connection
  expect(socket("/").wrap).toBeUndefined();
  // The handler is only a function, so a test can call it with a fake connection.
  const fake: Pick<Socket, "send"> = { send: async () => {} };
  expect(fake.send("x")).resolves.toBeUndefined();
});
