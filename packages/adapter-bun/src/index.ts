import {
  type App,
  type DefineService,
  HttpError,
  type RunOptions,
  toProblemResponse,
} from "@soyts/core";
import {
  type Accept,
  type Connection,
  type Host,
  isValidHost,
  isWebSocketRequest,
  maxSocketBytes,
  type Receiver,
  runOn,
  type ServeOptions,
  type Server,
  serve,
  serverUrl,
  unsupportedMethods,
} from "@soyts/core/host";

/**
 * If a body isn't read to the end, Bun keeps the connection busy, and server.stop() never finishes.
 * This asks Bun to close the connection after the response. Reading the body here instead could
 * take data that the app is still forwarding.
 */
function closeIfBodyUnread(request: Request, response: Response): Response {
  if (request.body === null || (request.bodyUsed && response.status < 400)) return response;
  const headers = new Headers(response.headers);
  headers.set("connection", "close");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/** With an invalid Host, Bun's request.url isn't a complete URL. */
function isValid(request: Request): boolean {
  const host = request.headers.get("host");
  return (host === null || isValidHost(host)) && URL.canParse(request.url);
}

// Connections that are idle for this long are closed.
const idleSeconds = 10;

/**
 * Disconnects a WebSocket that has been quiet for this long. Bun sends a ping first, and a client
 * that's still there answers it.
 */
const socketIdleSeconds = 30;

interface SocketData {
  open: Accept["open"];
  receiver?: Receiver;
  /** Calls to send() that wait for the buffer to drain. */
  waiting: (() => void)[];
}

const release = ({ waiting }: SocketData) => {
  for (const resolve of waiting.splice(0)) resolve();
};

const websocket: Bun.WebSocketHandler<SocketData> = {
  idleTimeout: socketIdleSeconds,
  // core checks the smaller limit of each route.
  maxPayloadLength: maxSocketBytes,
  backpressureLimit: maxSocketBytes,
  // By default, Bun silently drops messages.
  closeOnBackpressureLimit: true,
  open(ws) {
    ws.binaryType = "uint8array";
    ws.data.receiver = ws.data.open({
      send(message) {
        // -1 means the message is in the buffer, but the client can't keep up.
        if (ws.send(message) !== -1) return;
        return new Promise((resolve) => void ws.data.waiting.push(resolve));
      },
      close: (code, reason) => ws.close(code, reason),
      pause: () => ws.pause(),
      resume: () => ws.resume(),
    });
  },
  message: (ws, message) => ws.data.receiver?.message(message),
  drain: (ws) => release(ws.data),
  close(ws) {
    ws.data.receiver?.closed();
    release(ws.data);
  },
};

/**
 * Bun treats a quiet stream as idle. This extends the time limit until the response has been sent.
 * After that, the connection closes when it's idle, as usual.
 */
function createKeepAlive() {
  let fresh: Request[] = [];
  const sending = new Set<Request>();
  let timer: ReturnType<typeof setInterval> | undefined;

  /**
   * Bun no longer returns an address once the response has been sent or the connection has closed.
   */
  const isSending = (server: Bun.Server<SocketData>, request: Request) =>
    server.requestIP(request) !== null;

  function extend(server: Bun.Server<SocketData>) {
    for (const request of sending) {
      if (isSending(server, request)) server.timeout(request, idleSeconds);
      else sending.delete(request);
    }
    if (sending.size > 0) return;
    clearInterval(timer);
    timer = undefined;
  }

  /** Call it when a response starts. */
  return (server: Bun.Server<SocketData>, request: Request) => {
    // Most responses are sent at once. Only those still going in the next turn of the event loop
    // need tracking.
    if (fresh.push(request) > 1) return;
    setImmediate(() => {
      const batch = fresh;
      fresh = [];
      for (const item of batch) if (isSending(server, item)) sending.add(item);
      if (sending.size === 0 || timer) return;
      timer = setInterval(extend, (idleSeconds * 1000) / 2, server);
      timer.unref();
    });
  };
}

export function createServer(app: App, options: ServeOptions): Server {
  const { logger = console } = options;
  const keepAlive = createKeepAlive();
  let closing = new AbortController();
  let server: Bun.Server<SocketData> | undefined;

  /** The app might not come from createApp, so errors have to be caught here too. */
  async function respond(request: Request, connection: Connection): Promise<Response> {
    if (unsupportedMethods.has(request.method)) return toProblemResponse(new HttpError(501));
    if (!isValid(request)) return toProblemResponse(new HttpError(400));
    try {
      return await serve(app, request, connection);
    } catch (error) {
      // Errors from a client that disconnected aren't the server's fault.
      if (!request.signal.aborted)
        logger.error("Request failed", { error, method: request.method });
      return toProblemResponse(error);
    }
  }

  return {
    get url() {
      if (!server) throw new Error("The server hasn't started");
      return serverUrl(options.hostname, server.port as number);
    },
    async start() {
      if (server) throw new Error("The server has already started");
      closing = new AbortController();
      server = Bun.serve<SocketData>({
        websocket,
        port: options.port,
        ...(options.hostname === undefined ? {} : { hostname: options.hostname }),
        idleTimeout: idleSeconds,
        // By default, Bun itself returns 413 above 128 MB, whatever maxBodyBytes a route allows.
        // The app controls the limit instead.
        maxRequestBodySize: Number.POSITIVE_INFINITY,
        fetch: async (request, self) => {
          // Without this, Bun disconnects a handler that runs longer than the idle limit. The app
          // controls the time limit instead.
          self.timeout(request, 0);
          let upgraded = false;
          const upgrade = ({ headers, open }: Accept) => {
            upgraded = self.upgrade(request, { headers, data: { open, waiting: [] } });
            if (!upgraded) throw new HttpError(400, { detail: "WebSocket handshake failed" });
            return new Response(null);
          };
          try {
            const response = await respond(request, {
              clientAddress: self.requestIP(request)?.address,
              shutdown: closing.signal,
              upgrade: isWebSocketRequest(request) ? upgrade : undefined,
            });
            // After an upgrade, Bun doesn't allow a Response.
            if (upgraded) return undefined as unknown as Response;
            return closeIfBodyUnread(request, response);
          } finally {
            // Without this, idle connections would never close after the response.
            if (!upgraded) {
              self.timeout(request, idleSeconds);
              keepAlive(self, request);
            }
          }
        },
      });
    },
    async stop(signal) {
      const active = server;
      if (!active) return;
      server = undefined;

      const force = () => void active.stop(true);
      const stopped = active.stop();
      closing.abort();
      if (signal?.aborted) force();
      else signal?.addEventListener("abort", force, { once: true });
      try {
        await stopped;
      } finally {
        signal?.removeEventListener("abort", force);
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
