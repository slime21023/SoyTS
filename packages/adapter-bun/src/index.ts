import type { App, ServeOptions, Server } from "@soyts/core";

export function serve(app: App, options: ServeOptions): Server {
  const server = Bun.serve({
    port: options.port,
    fetch: (request) => app.fetch(request),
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
