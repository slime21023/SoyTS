import {
  type Accept,
  type App,
  type DefineService,
  HttpError,
  isWebSocketRequest,
  maxSocketBytes,
  type Receiver,
  type RunOptions,
  type ServeOptions,
  type Server,
  setClientAddress,
  setShutdownSignal,
  setUpgrade,
  toProblemResponse,
} from "@soyts/core";
import { type Host, runOn } from "@soyts/core/host";

/**
 * body 沒讀完時，Bun 會一直占著連線，server.stop() 也就等不到結束。
 * 請 Bun 回應完就關閉連線。不代為讀取 body，避免吃掉 app 正在轉送的資料。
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

// 主機名稱或 [IPv6]，可以帶 port。其他字元可能改變組出來的網址路徑。
const validHost = /^(\[[0-9a-fA-F:.]+\]|[\w.-]+)(:\d{1,5})?$/;

/** Host 不合法時，Bun 給的 request.url 不是完整網址。 */
function isValid(request: Request): boolean {
  const host = request.headers.get("host");
  return (host === null || validHost.test(host)) && URL.canParse(request.url);
}

/** 監聽所有介面時，回報可以直接連線的 localhost。 */
function serverUrl(hostname: string | undefined, port: number): URL {
  const all = hostname === undefined || hostname === "0.0.0.0" || hostname === "::";
  const host = all ? "localhost" : hostname.includes(":") ? `[${hostname}]` : hostname;
  return new URL(`http://${host}:${port}/`);
}

// Request 不接受這些方法。
const unsupportedMethods = new Set(["CONNECT", "TRACE", "TRACK"]);

// 連線閒置超過這個秒數就關閉。
const idleSeconds = 10;

/** WebSocket 安靜這麼久就斷線。Bun 會先送 ping，用戶端還在就會回覆。 */
const socketIdleSeconds = 30;

interface SocketData {
  accept: Accept;
  receiver?: Receiver;
  /** 等緩衝區清空的 send()。 */
  waiting: (() => void)[];
}

const release = ({ waiting }: SocketData) => {
  for (const resolve of waiting.splice(0)) resolve();
};

const websocket: Bun.WebSocketHandler<SocketData> = {
  idleTimeout: socketIdleSeconds,
  // 每條路由更小的上限由 core 檢查。
  maxPayloadLength: maxSocketBytes,
  backpressureLimit: maxSocketBytes,
  // 預設是默默丟掉訊息。
  closeOnBackpressureLimit: true,
  open(ws) {
    ws.binaryType = "uint8array";
    ws.data.receiver = ws.data.accept.open({
      send(message) {
        // -1 代表已經排進緩衝區，但用戶端來不及收。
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
 * Bun 把安靜的串流也當成閒置。回應送完之前持續延長時限，
 * 送完後就不再延長，連線照常在閒置後關閉。
 */
function createKeepAlive() {
  let fresh: Request[] = [];
  const sending = new Set<Request>();
  let timer: ReturnType<typeof setInterval> | undefined;

  /** 回應送完或連線關閉後，Bun 不再提供位址。 */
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

  /** 開始送出回應時呼叫。 */
  return (server: Bun.Server<SocketData>, request: Request) => {
    // 多數回應立刻送完，下一輪事件迴圈還在送的才需要追蹤。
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

  /** app 可能不是 createApp 建立的，錯誤在這裡也要接住。 */
  async function respond(request: Request): Promise<Response> {
    if (unsupportedMethods.has(request.method)) return toProblemResponse(new HttpError(501));
    if (!isValid(request)) return toProblemResponse(new HttpError(400));
    try {
      return await app.fetch(request);
    } catch (error) {
      // 用戶端中斷造成的錯誤不是伺服器的問題。
      if (!request.signal.aborted) logger.error("請求處理失敗", { error, method: request.method });
      return toProblemResponse(error);
    }
  }

  return {
    get url() {
      if (!server) throw new Error("服務尚未啟動");
      return serverUrl(options.hostname, server.port as number);
    },
    async start() {
      if (server) throw new Error("服務已經啟動");
      closing = new AbortController();
      server = Bun.serve<SocketData>({
        websocket,
        port: options.port,
        ...(options.hostname === undefined ? {} : { hostname: options.hostname }),
        idleTimeout: idleSeconds,
        // Bun 預設超過 128 MB 就自己回 413，路由放寬的 maxBodyBytes 會沒有作用。上限由 app 控制。
        maxRequestBodySize: Number.POSITIVE_INFINITY,
        fetch: async (request, self) => {
          // 否則執行超過閒置秒數的 handler 會被直接斷線。時限由 app 控制。
          self.timeout(request, 0);
          const address = self.requestIP(request)?.address;
          if (address !== undefined) setClientAddress(request, address);
          setShutdownSignal(request, closing.signal);
          let upgraded = false;
          if (isWebSocketRequest(request)) {
            setUpgrade(request, (accept) => {
              const { headers } = accept;
              upgraded = self.upgrade(request, { headers, data: { accept, waiting: [] } });
              if (!upgraded) throw new HttpError(400, { detail: "WebSocket 握手失敗" });
              return new Response(null);
            });
          }
          try {
            const response = await respond(request);
            // 已經升級，Bun 規定不可以再回傳 Response。
            if (upgraded) return undefined as unknown as Response;
            return closeIfBodyUnread(request, response);
          } finally {
            // 一定要改回來，否則回應完的閒置連線永遠不會關閉。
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

/** 啟動服務，收到 SIGINT 或 SIGTERM 後平順關閉並結束程序。 */
export const run = (define: DefineService, options?: RunOptions): Promise<void> =>
  runOn(host, define, options);
