import type { App, ServeOptions, Server } from "@soyts/core";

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

export function createServer(app: App, options: ServeOptions): Server {
  let server: ReturnType<typeof Bun.serve> | undefined;

  return {
    get url() {
      if (!server) throw new Error("服務尚未啟動");
      return server.url;
    },
    async start() {
      if (server) throw new Error("服務已經啟動");
      server = Bun.serve({
        port: options.port,
        fetch: async (request) => closeIfBodyUnread(request, await app.fetch(request)),
      });
    },
    async stop(signal) {
      const active = server;
      if (!active) return;
      server = undefined;

      const force = () => void active.stop(true);
      const stopped = active.stop();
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

export { onShutdownSignal, type ShutdownOptions } from "./shutdown.ts";
