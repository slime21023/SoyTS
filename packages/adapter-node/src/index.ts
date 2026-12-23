import {
  createServer as createHttpServer,
  type Server as HttpServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  type App,
  HttpError,
  type ServeOptions,
  type Server,
  toProblemResponse,
} from "@soyts/core";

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
  for (const [name, values] of Object.entries(incoming.headersDistinct)) {
    for (const value of values ?? []) headers.append(name, value);
  }
  const method = incoming.method ?? "GET";
  const init: RequestInit & { duplex?: "half" } = { method, headers, signal };
  if (method !== "GET" && method !== "HEAD") {
    init.body = Readable.toWeb(incoming) as ReadableStream;
    init.duplex = "half";
  }
  return new Request(url, init);
}

async function send(response: Response, outgoing: ServerResponse): Promise<void> {
  outgoing.statusCode = response.status;
  outgoing.setHeaders(response.headers);
  if (response.body === null) {
    outgoing.end();
    return;
  }
  await pipeline(
    Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]),
    outgoing,
  );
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

export function createServer(app: App, options: ServeOptions): Server {
  let active: { server: HttpServer; url: URL } | undefined;

  async function handle(incoming: IncomingMessage, outgoing: ServerResponse) {
    // 回應還沒送完連線就關閉，代表用戶端中斷了。
    const disconnected = new AbortController();
    outgoing.once("close", () => {
      if (!outgoing.writableFinished) disconnected.abort();
    });
    try {
      const url = requestUrl(incoming);
      const response =
        url === undefined
          ? toProblemResponse(new HttpError(400))
          : await app.fetch(toRequest(incoming, url, disconnected.signal));
      await send(response, outgoing);
    } catch (error) {
      if (disconnected.signal.aborted) return;
      console.error(error);
      if (outgoing.headersSent) outgoing.destroy();
      else outgoing.writeHead(500).end();
    } finally {
      discardBody(incoming);
    }
  }

  return {
    get url() {
      if (!active) throw new Error("服務尚未啟動");
      return active.url;
    },
    async start() {
      if (active) throw new Error("服務已經啟動");
      const server = createHttpServer(handle);
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(options.port, resolve);
      });
      const { port } = server.address() as AddressInfo;
      active = { server, url: new URL(`http://localhost:${port}/`) };
    },
    async stop(signal) {
      if (!active) return;
      const { server } = active;
      active = undefined;

      // close() 只清掉呼叫當下閒置的連線。之後才處理完的要持續清，
      // 否則得等 keep-alive 逾時。
      const sweep = setInterval(() => server.closeIdleConnections(), 50);
      const force = () => server.closeAllConnections();
      const stopped = new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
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

export { onShutdownSignal, type ShutdownOptions } from "./shutdown.ts";
