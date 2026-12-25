/**
 * WebSocket behavior. The client is the WebSocket built into each runtime. Raw connections check
 * the details of the handshake.
 */
import assert from "node:assert/strict";
import { once } from "node:events";
import { connect, type Socket as NetSocket } from "node:net";
import { type App, behindProxy, createApp, HttpError, type Logger, routes } from "@soyts/core";
import type { Server } from "@soyts/core/host";
import type { Case, CreateServer } from "./index.ts";

const silent: Logger = { info() {}, warn() {}, error() {} };
const { get, socket, group } = routes();
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Took longer than ${ms} ms`)), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

async function serving(
  createServer: CreateServer,
  app: App,
  use: (server: Server) => Promise<void>,
): Promise<void> {
  const server = createServer(app, { port: 0, logger: silent });
  await server.start();
  try {
    await use(server);
  } finally {
    await server.stop(AbortSignal.timeout(2000));
  }
}

type Data = string | Uint8Array<ArrayBuffer>;

/** A connected client. */
export async function dial(server: Pick<Server, "url">, path: string) {
  const url = new URL(path, server.url);
  url.protocol = "ws:";
  const ws = new WebSocket(url);
  ws.binaryType = "arraybuffer";
  const received: Data[] = [];
  let wake = () => {};
  ws.addEventListener("message", ({ data }) => {
    received.push(typeof data === "string" ? data : new Uint8Array(data as ArrayBuffer));
    wake();
  });
  const closed = new Promise<number>((resolve) => {
    ws.addEventListener("close", ({ code }) => resolve(code));
  });
  await within(
    2000,
    new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve);
      ws.addEventListener("error", () => reject(new Error("Can't connect")));
    }),
  );
  /** Waits for `count` messages. */
  const receive = (count: number) =>
    within(
      5000,
      (async () => {
        while (received.length < count) {
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
        }
        return received;
      })(),
    );
  return { send: (data: Data) => ws.send(data), close: () => ws.close(), receive, closed };
}

/** Sends a raw handshake, and returns the connection and the start of the response. */
export async function handshake(
  server: Pick<Server, "url">,
  path: string,
  headers: Record<string, string> = {},
) {
  const lines = Object.entries({
    host: "localhost",
    connection: "Upgrade",
    upgrade: "websocket",
    "sec-websocket-version": "13",
    "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
    ...headers,
  }).map(([name, value]) => `${name}: ${value}\r\n`);
  const connection: NetSocket = connect(Number(server.url.port), server.url.hostname);
  connection.on("error", () => {});
  connection.write(`GET ${path} HTTP/1.1\r\n${lines.join("")}\r\n`);
  const [data] = (await within(2000, once(connection, "data"))) as [Buffer];
  const text = data.toString("latin1");
  return { connection, status: Number(text.slice(9, 12)), head: text.toLowerCase() };
}

const echo = socket("/echo").handle(async (c) => {
  for await (const message of c.socket) await c.socket.send(message);
});

export const socketCases: Case[] = [
  {
    name: "WebSocket sends and receives text and binary messages, and closes when the handler returns",
    run: (createServer) => {
      const app = createApp([
        socket("/rooms/:id").handle(async (c) => {
          await c.socket.send(`room ${c.params.id}`);
          for await (const message of c.socket) {
            if (message === "bye") return;
            await c.socket.send(message);
          }
        }),
      ]);
      return serving(createServer, app, async (server) => {
        const client = await dial(server, "/rooms/7");
        client.send("茶 🍵");
        client.send(new Uint8Array([0, 255]));
        client.send("");
        client.send("bye");
        const expected = ["room 7", "茶 🍵", new Uint8Array([0, 255]), ""];
        assert.deepEqual(await client.receive(4), expected);
        assert.equal(await within(2000, client.closed), 1000);
      });
    },
  },
  {
    name: "the WebSocket handshake goes through guards and the origin check, and a rejection is a normal HTTP response",
    run: (createServer) => {
      const requireToken = (c: { request: Request }) => {
        if (!new URL(c.request.url).searchParams.has("token")) throw new HttpError(401);
      };
      const app = createApp(
        [group("/ws", [requireToken], [echo]), get("/").handle(() => new Response("ok"))],
        { logger: silent },
      );
      return serving(createServer, app, async (server) => {
        const attempt = async (path: string, headers?: Record<string, string>) => {
          const { connection, status, head } = await handshake(server, path, headers);
          connection.destroy();
          // Every response has it, including a 101.
          assert.match(head, /\r\nx-request-id: \S+\r\n/);
          return status;
        };
        assert.equal(await attempt("/ws/echo"), 401);
        assert.equal(await attempt("/ws/echo?token"), 101);
        assert.equal(await attempt("/ws/echo?token", { origin: "http://localhost" }), 101);
        assert.equal(await attempt("/ws/echo?token", { origin: "https://evil.test" }), 403);
        assert.equal(await attempt("/ws/echo?token", { "sec-websocket-key": "x" }), 400);
        assert.equal(await attempt("/nothing"), 404);
        // Normal routes ignore a request to upgrade.
        assert.equal(await attempt("/"), 200);
        assert.equal(await attempt("/", { upgrade: "h2c" }), 200);
        assert.equal((await fetch(new URL("/ws/echo?token", server.url))).status, 426);
      });
    },
  },
  {
    name: "WebSocket connects through behindProxy and answers with the first subprotocol",
    run: (createServer) => {
      const app = behindProxy(createApp([echo]), { hops: 1 });
      return serving(createServer, app, async (server) => {
        const { connection, status, head } = await handshake(server, "/echo", {
          "x-forwarded-for": "203.0.113.7",
          "x-forwarded-proto": "https",
          "sec-websocket-protocol": "chat, other",
        });
        connection.destroy();
        assert.equal(status, 101);
        assert.match(head, /\r\nsec-websocket-protocol: chat\r\n/);
      });
    },
  },
  {
    name: "WebSocket closes with 1011 after a handler error and with 1009 after a message that's too large",
    run: (createServer) => {
      const app = createApp(
        [
          socket("/fail").handle(() => {
            throw new Error("boom");
          }),
          socket("/small", { maxMessageBytes: 10 }).handle(async (c) => {
            for await (const _ of c.socket);
          }),
        ],
        { logger: silent },
      );
      return serving(createServer, app, async (server) => {
        assert.equal(await within(2000, (await dial(server, "/fail")).closed), 1011);
        const small = await dial(server, "/small");
        small.send("12345678901");
        assert.equal(await within(2000, small.closed), 1009);
      });
    },
  },
  {
    name: "when a WebSocket client disappears, the loop ends and c.signal aborts",
    run: async (createServer) => {
      const finished = Promise.withResolvers<boolean>();
      const app = createApp([
        socket("/").handle(async (c) => {
          for await (const _ of c.socket);
          finished.resolve(c.signal.aborted);
        }),
      ]);
      await serving(createServer, app, async (server) => {
        const { connection } = await handshake(server, "/");
        connection.destroy();
        assert.equal(await within(2000, finished.promise), true);
      });
    },
  },
  {
    name: "send waits while a WebSocket client doesn't read, and is released by a disconnect",
    run: async (createServer) => {
      const total = 1000;
      let sent = 0;
      const finished = Promise.withResolvers<void>();
      const app = createApp([
        socket("/").handle(async (c) => {
          const chunk = "x".repeat(64 * 1024);
          while (sent < total && !c.signal.aborted) {
            await c.socket.send(chunk);
            sent++;
          }
          finished.resolve();
        }),
      ]);
      await serving(createServer, app, async (server) => {
        const { connection } = await handshake(server, "/");
        connection.pause();
        await sleep(500);
        const stalled = sent;
        await sleep(200);
        assert.ok(stalled < total, "It didn't wait for the client");
        assert.equal(sent, stalled);
        connection.destroy();
        await within(2000, finished.promise);
      });
    },
  },
  {
    name: "a slow WebSocket handler loses no messages",
    run: (createServer) => {
      const app = createApp([
        socket("/", { maxMessageBytes: 200_000 }).handle(async (c) => {
          let count = 0;
          for await (const message of c.socket) {
            await sleep(5);
            await c.socket.send(`${count++} ${message.length}`);
          }
        }),
      ]);
      return serving(createServer, app, async (server) => {
        const client = await dial(server, "/");
        for (let i = 0; i < 60; i++) client.send("y".repeat(100_000));
        const replies = await client.receive(60);
        assert.deepEqual(
          replies,
          Array.from({ length: 60 }, (_, i) => `${i} 100000`),
        );
        client.close();
      });
    },
  },
  {
    name: "WebSocket ends with 1001 at shutdown, and a handler that ignores it is cut off at the deadline",
    run: async (createServer) => {
      const ignored = Promise.withResolvers<boolean>();
      const app = createApp([
        echo,
        socket("/stuck").handle(async (c) => {
          c.signal.addEventListener("abort", () => ignored.resolve(true));
          await new Promise(() => {});
        }),
      ]);
      const polite = createServer(app, { port: 0, logger: silent });
      await polite.start();
      const client = await dial(polite, "/echo");
      const stopping = polite.stop();
      assert.equal(await within(2000, client.closed), 1001);
      await within(2000, stopping);

      const forced = createServer(app, { port: 0, logger: silent });
      await forced.start();
      const stuck = await dial(forced, "/stuck");
      const deadline = new AbortController();
      const stopped = forced.stop(deadline.signal);
      assert.equal(await within(2000, ignored.promise), true);
      deadline.abort();
      await within(2000, stopped);
      await within(2000, stuck.closed);
    },
  },
];
