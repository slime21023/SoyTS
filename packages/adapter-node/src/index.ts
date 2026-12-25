import {
  createServer as createHttpServer,
  type Server as HttpServer,
  type IncomingMessage,
  ServerResponse,
} from "node:http";
import type { AddressInfo, Socket as NetSocket } from "node:net";
import { type Duplex, Readable } from "node:stream";
import {
  type App,
  type DefineService,
  HttpError,
  type RunOptions,
  toProblemResponse,
} from "@soyts/core";
import {
  type Accept,
  type Host,
  isLogged,
  isValidHost,
  maxSocketBytes,
  runOn,
  type ServeOptions,
  type Server,
  serve,
  serverUrl,
  type Upgrade,
  unsupportedMethods,
} from "@soyts/core/host";
import { type WebSocket, WebSocketServer } from "ws";

/**
 * Builds the complete URL of a request. Returns undefined if the Host or the path can't be trusted.
 * A backslash is rejected, because URL treats it as a slash and a proxy might not.
 */
function requestUrl(incoming: IncomingMessage): string | undefined {
  const host = incoming.headers.host ?? "localhost";
  const target = incoming.url ?? "/";
  if (!isValidHost(host) || !target.startsWith("/") || target.includes("\\")) return undefined;
  const url = `http://${host}${target}`;
  return URL.canParse(url) ? url : undefined;
}

function toRequest(incoming: IncomingMessage, url: string, signal: AbortSignal): Request {
  const headers = new Headers();
  const raw = incoming.rawHeaders;
  for (let i = 0; i < raw.length; i += 2) headers.append(raw[i] as string, raw[i + 1] as string);
  const method = incoming.method ?? "GET";
  const init: RequestInit & { duplex?: "half" } = { method, headers, signal };
  if (method !== "GET" && method !== "HEAD") {
    init.body = Readable.toWeb(incoming) as ReadableStream;
    init.duplex = "half";
  }
  return new Request(url, init);
}

/** Waits for a full buffer to drain, or for the connection to close. */
async function write(outgoing: ServerResponse, chunk: Uint8Array): Promise<void> {
  if (outgoing.write(chunk) || outgoing.destroyed) return;
  await new Promise<void>((resolve) => {
    const done = () => {
      outgoing.off("drain", done).off("close", done);
      resolve();
    };
    outgoing.on("drain", done).on("close", done);
  });
}

/**
 * Reads the body directly. Converting it to a Node.js stream costs more than sending a small
 * response.
 */
async function send(response: Response, outgoing: ServerResponse): Promise<void> {
  outgoing.statusCode = response.status;
  outgoing.setHeaders(response.headers);
  if (response.body === null) {
    outgoing.end();
    return;
  }
  const reader = response.body.getReader();
  // Tell the source to stop when the client disconnects. This also ends a pending read().
  const cancel = () => void reader.cancel().catch(() => {});
  if (outgoing.destroyed) return cancel();
  outgoing.once("close", cancel);
  try {
    const first = await reader.read();
    if (first.done) {
      outgoing.end();
      return;
    }
    // Most responses have one chunk. Sending it together with the headers lets Node.js add
    // Content-Length. Wait at most one turn of the event loop, so that the first chunk of a stream
    // isn't held back.
    const second = reader.read();
    // Nothing awaits this while the first chunk is written. The await below handles a failure.
    second.catch(() => {});
    const waited = new Promise<undefined>((resolve) => setImmediate(resolve, undefined));
    if ((await Promise.race([second, waited]))?.done) {
      outgoing.end(first.value);
      return;
    }
    await write(outgoing, first.value);
    for (let next = await second; !next.done; next = await reader.read()) {
      await write(outgoing, next.value);
    }
    outgoing.end();
  } catch (error) {
    // The content is incomplete. Disconnecting tells the client.
    outgoing.destroy();
    cancel();
    throw error;
  }
}

/**
 * Reads and drops an unread body after the response, because it would keep the connection busy.
 * Node.js normally does this, but not once the body has become a web stream.
 */
function discardBody(incoming: IncomingMessage): void {
  if (incoming.complete) return;
  incoming.removeAllListeners("data");
  incoming.resume();
}

/** How often to send a ping. A client that didn't answer the last one counts as disconnected. */
const pingMs = 15_000;
// Below this amount of unsent data, there's no need to wait for the client.
const highWaterMark = 64 * 1024;

function serveSocket(ws: WebSocket, accept: Accept): void {
  const receiver = accept.open({
    send(message) {
      // If the client never reads, data piles up in memory.
      if (ws.bufferedAmount > maxSocketBytes) {
        ws.terminate();
        return undefined;
      }
      return new Promise((resolve) => {
        // Also called when the connection breaks. The close event handles the reason.
        ws.send(message, () => resolve());
        if (ws.bufferedAmount < highWaterMark) resolve();
      });
    },
    close: (code, reason) => ws.close(code, reason),
    pause: () => ws.pause(),
    resume: () => ws.resume(),
  });
  let alive = true;
  const timer = setInterval(() => {
    // While receiving is paused, the answer can't be read, so a missing one doesn't mean a
    // disconnect.
    if (!alive && !ws.isPaused) return ws.terminate();
    alive = false;
    ws.ping();
  }, pingMs);
  ws.on("pong", () => {
    alive = true;
  });
  ws.on("message", (data: Buffer, isBinary) => {
    alive = true;
    receiver.message(
      isBinary ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : data.toString(),
    );
  });
  // A close event always follows.
  ws.on("error", () => {});
  ws.on("close", () => {
    clearInterval(timer);
    receiver.closed();
  });
}

// Once a Request is garbage collected, its signal never aborts, and a response that's still
// streaming would miss the disconnect. This keeps it for as long as the connection.
const requests = new WeakMap<IncomingMessage, Request>();

export function createServer(app: App, options: ServeOptions): Server {
  const { logger = console } = options;
  let closing = new AbortController();
  let active: { server: HttpServer; url: URL } | undefined;

  /** The app might not come from createApp, so errors have to be caught here too. */
  async function respond(
    incoming: IncomingMessage,
    signal: AbortSignal,
    upgrade?: Upgrade,
  ): Promise<Response> {
    if (unsupportedMethods.has(incoming.method ?? "")) return toProblemResponse(new HttpError(501));
    const url = requestUrl(incoming);
    if (url === undefined) return toProblemResponse(new HttpError(400));
    const request = toRequest(incoming, url, signal);
    requests.set(incoming, request);
    const connection = {
      clientAddress: incoming.socket.remoteAddress,
      shutdown: closing.signal,
      upgrade,
    };
    try {
      return await serve(app, request, connection);
    } catch (error) {
      if (!signal.aborted) logger.error("Request failed", { error, method: request.method });
      return toProblemResponse(error);
    }
  }

  async function handle(incoming: IncomingMessage, outgoing: ServerResponse) {
    // If the connection closes before the response has been sent, the client disconnected.
    const disconnected = new AbortController();
    outgoing.once("close", () => {
      if (!outgoing.writableFinished) disconnected.abort();
    });
    try {
      await send(await respond(incoming, disconnected.signal), outgoing);
    } catch (error) {
      if (disconnected.signal.aborted) return;
      if (!isLogged(error))
        logger.error("Failed to send response", { error, method: incoming.method });
      if (outgoing.headersSent) outgoing.destroy();
      else outgoing.writeHead(500).end();
    } finally {
      discardBody(incoming);
    }
  }

  const sockets = new Set<Duplex>();
  const wss = new WebSocketServer({ noServer: true, maxPayload: maxSocketBytes });

  async function handleUpgrade(incoming: IncomingMessage, socket: Duplex, head: Buffer) {
    // HttpServer doesn't track upgraded connections, so stopping has to handle them.
    sockets.add(socket);
    const disconnected = new AbortController();
    socket.once("close", () => {
      sockets.delete(socket);
      disconnected.abort();
    });
    const ignore = () => {};
    socket.on("error", ignore);

    let upgraded = false;
    const response = await respond(incoming, disconnected.signal, (accept) => {
      const addHeaders = (lines: string[]) => {
        for (const [name, value] of accept.headers) lines.push(`${name}: ${value}`);
      };
      wss.once("headers", addHeaders);
      wss.handleUpgrade(incoming, socket, head, (ws) => {
        upgraded = true;
        serveSocket(ws, accept);
      });
      wss.off("headers", addHeaders);
      if (!upgraded) throw new HttpError(400, { detail: "WebSocket handshake failed" });
      return new Response(null);
    });
    if (upgraded || socket.destroyed) return;
    // Reject the connection with a normal HTTP response.
    const outgoing = new ServerResponse(incoming);
    outgoing.shouldKeepAlive = false;
    outgoing.assignSocket(socket as NetSocket);
    outgoing.once("finish", () => socket.end());
    await send(response, outgoing).catch(() => socket.destroy());
  }

  return {
    get url() {
      if (!active) throw new Error("The server hasn't started");
      return active.url;
    },
    async start() {
      if (active) throw new Error("The server has already started");
      closing = new AbortController();
      const server = createHttpServer(
        {
          // Requests to upgrade to another protocol, such as h2c, are treated as normal requests.
          shouldUpgradeCallback: ({ headers }) => headers.upgrade?.toLowerCase() === "websocket",
        },
        handle,
      );
      server.on("upgrade", (incoming, socket, head) => {
        void handleUpgrade(incoming, socket, head);
      });
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(
          {
            port: options.port,
            ...(options.hostname === undefined ? {} : { host: options.hostname }),
          },
          resolve,
        );
      });
      const { port } = server.address() as AddressInfo;
      active = { server, url: serverUrl(options.hostname, port) };
    },
    async stop(signal) {
      if (!active) return;
      const { server } = active;
      active = undefined;

      // close() only drops connections that are idle at that moment. Keep dropping those that
      // become idle later, or stopping would wait for the keep-alive timeout.
      const sweep = setInterval(() => server.closeIdleConnections(), 50);
      const force = () => {
        server.closeAllConnections();
        for (const socket of sockets) socket.destroy();
      };
      const closed = new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
      const stopped = closed.then(async () => {
        await Promise.all(
          [...sockets].map((socket) => new Promise((resolve) => socket.once("close", resolve))),
        );
      });
      closing.abort();
      if (signal?.aborted) force();
      else signal?.addEventListener("abort", force, { once: true });
      try {
        await stopped;
      } finally {
        signal?.removeEventListener("abort", force);
        clearInterval(sweep);
      }
    },
  };
}

const host: Host = {
  env: process.env,
  createServer,
  onSignal(listener) {
    process.on("SIGINT", listener);
    process.on("SIGTERM", listener);
  },
  exit: (code) => process.exit(code),
};

/** Starts a service, and shuts it down cleanly and exits on SIGINT or SIGTERM. */
export const run = (define: DefineService, options?: RunOptions): Promise<void> =>
  runOn(host, define, options);
