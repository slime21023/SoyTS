import type { App, ServeOptions, Server } from "@soyts/core";

export function serve(app: App, options: ServeOptions): Server {
  const server = Bun.serve({
    port: options.port,
    fetch: (request) => app.fetch(request),
  });
  return {
    url: server.url,
    stop: async () => {
      await server.stop();
    },
  };
}
