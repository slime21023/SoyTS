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

export function serve(app: App, options: ServeOptions): Server {
  const server = Bun.serve({
    port: options.port,
    fetch: async (request) => closeIfBodyUnread(request, await app.fetch(request)),
  });
  return {
    url: server.url,
    stop: async (signal) => {
      const force = () => void server.stop(true);
      const stopped = server.stop();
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
