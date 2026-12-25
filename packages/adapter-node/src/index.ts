import {
  createServer as createHttpServer,
  type Server as HttpServer,
  type IncomingMessage,
  ServerResponse,
} from "node:http";
import type { AddressInfo, Socket as NetSocket } from "node:net";
import { type Duplex, Readable } from "node:stream";
import {
  type Accept,
  type App,
  type DefineService,
  HttpError,
  isLogged,
  maxSocketBytes,
  type RunOptions,
  type ServeOptions,
  type Server,
  setClientAddress,
  setShutdownSignal,
  setUpgrade,
  toProblemResponse,
  type Upgrade,
} from "@soyts/core";
import { type Host, runOn } from "@soyts/core/host";
import { type WebSocket, WebSocketServer } from "ws";

// 主機名稱或 [IPv6]，可以帶 port。其他字元可能改變組出來的網址路徑。
const validHost = /^(\[[0-9a-fA-F:.]+\]|[\w.-]+)(:\d{1,5})?$/;

/**
 * 組出請求的完整網址。Host 或請求路徑不可信任時回傳 undefined。
 * 反斜線會被 URL 當成斜線，代理伺服器不一定這樣解讀，所以拒絕。
 */
function requestUrl(incoming: IncomingMessage): string | undefined {
  const host = incoming.headers.host ?? "localhost";
  const target = incoming.url ?? "/";
  if (!validHost.test(host) || !target.startsWith("/") || target.includes("\\")) return undefined;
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

/** 緩衝區滿了就等到清空，或連線關閉。 */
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

/** 直接讀取 body，不轉成 Node 的串流，因為轉換的成本比送出小型回應還高。 */
async function send(response: Response, outgoing: ServerResponse): Promise<void> {
  outgoing.statusCode = response.status;
  outgoing.setHeaders(response.headers);
  if (response.body === null) {
    outgoing.end();
    return;
  }
  const reader = response.body.getReader();
  // 用戶端離線就通知來源停止，正在等的 read() 也會結束。
  const cancel = () => void reader.cancel().catch(() => {});
  if (outgoing.destroyed) return cancel();
  outgoing.once("close", cancel);
  try {
    const first = await reader.read();
    if (first.done) {
      outgoing.end();
      return;
    }
    // 多數回應只有一塊，和 header 一起送出，Node 會附上 Content-Length。
    // 最多等一輪事件迴圈，串流的第一塊才不會被扣住。
    const second = reader.read();
    // 寫入第一塊時還沒有人等它，失敗由後面的 await 處理。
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
    // 內容不完整，斷線讓用戶端知道。
    outgoing.destroy();
    cancel();
    throw error;
  }
}

/**
 * 沒讀完的 body 會讓連線一直被占用，回應送出後讀掉丟棄。
 * Node 原本會自己處理，但 body 交給 Web stream 之後就不會了。
 */
function discardBody(incoming: IncomingMessage): void {
  if (incoming.complete) return;
  incoming.removeAllListeners("data");
  incoming.resume();
}

/** 監聽所有介面時，回報可以直接連線的 localhost。 */
function serverUrl(hostname: string | undefined, port: number): URL {
  const all = hostname === undefined || hostname === "0.0.0.0" || hostname === "::";
  const host = all ? "localhost" : hostname.includes(":") ? `[${hostname}]` : hostname;
  return new URL(`http://${host}:${port}/`);
}

/** 每隔這麼久送一次 ping。上一次沒有回覆就當成已經斷線。 */
const pingMs = 15_000;
// 沒送出的資料少於這個大小時，不必等用戶端收下。
const highWaterMark = 64 * 1024;

function serveSocket(ws: WebSocket, accept: Accept): void {
  const receiver = accept.open({
    send(message) {
      // 用戶端一直不收，資料會不斷堆在記憶體裡。
      if (ws.bufferedAmount > maxSocketBytes) {
        ws.terminate();
        return undefined;
      }
      return new Promise((resolve) => {
        // 連線中斷時也會呼叫。原因由 close 事件處理。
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
    // 暫停接收時讀不到回覆，不能當成斷線。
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
  // 之後一定會有 close 事件。
  ws.on("error", () => {});
  ws.on("close", () => {
    clearInterval(timer);
    receiver.closed();
  });
}

// Request 不接受這些方法。
const unsupportedMethods = new Set(["CONNECT", "TRACE", "TRACK"]);

// Request 被回收後 signal 就不會再中止，回應還在串流時會收不到斷線，所以留到連線結束。
const requests = new WeakMap<IncomingMessage, Request>();

export function createServer(app: App, options: ServeOptions): Server {
  const { logger = console } = options;
  let closing = new AbortController();
  let active: { server: HttpServer; url: URL } | undefined;

  /** app 可能不是 createApp 建立的，錯誤在這裡也要接住。 */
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
    const address = incoming.socket.remoteAddress;
    if (address !== undefined) setClientAddress(request, address);
    setShutdownSignal(request, closing.signal);
    if (upgrade) setUpgrade(request, upgrade);
    try {
      return await app.fetch(request);
    } catch (error) {
      if (!signal.aborted) logger.error("請求處理失敗", { error, method: request.method });
      return toProblemResponse(error);
    }
  }

  async function handle(incoming: IncomingMessage, outgoing: ServerResponse) {
    // 回應還沒送完連線就關閉，代表用戶端中斷了。
    const disconnected = new AbortController();
    outgoing.once("close", () => {
      if (!outgoing.writableFinished) disconnected.abort();
    });
    try {
      await send(await respond(incoming, disconnected.signal), outgoing);
    } catch (error) {
      if (disconnected.signal.aborted) return;
      if (!isLogged(error)) logger.error("回應傳送失敗", { error, method: incoming.method });
      if (outgoing.headersSent) outgoing.destroy();
      else outgoing.writeHead(500).end();
    } finally {
      discardBody(incoming);
    }
  }

  const sockets = new Set<Duplex>();
  const wss = new WebSocketServer({ noServer: true, maxPayload: maxSocketBytes });

  async function handleUpgrade(incoming: IncomingMessage, socket: Duplex, head: Buffer) {
    // 升級後的連線不歸 HttpServer 管，關閉時要自己處理。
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
      if (!upgraded) throw new HttpError(400, { detail: "WebSocket 握手失敗" });
      return new Response(null);
    });
    if (upgraded || socket.destroyed) return;
    // 拒絕連線，照一般的 HTTP 回應。
    const outgoing = new ServerResponse(incoming);
    outgoing.shouldKeepAlive = false;
    outgoing.assignSocket(socket as NetSocket);
    outgoing.once("finish", () => socket.end());
    await send(response, outgoing).catch(() => socket.destroy());
  }

  return {
    get url() {
      if (!active) throw new Error("服務尚未啟動");
      return active.url;
    },
    async start() {
      if (active) throw new Error("服務已經啟動");
      closing = new AbortController();
      const server = createHttpServer(
        {
          // 其他協定的升級要求（例如 h2c）當成一般請求。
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

      // close() 只清掉呼叫當下閒置的連線。之後才處理完的要持續清，
      // 否則得等 keep-alive 逾時。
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

/** 啟動服務，收到 SIGINT 或 SIGTERM 後平順關閉並結束程序。 */
export const run = (define: DefineService, options?: RunOptions): Promise<void> =>
  runOn(host, define, options);
