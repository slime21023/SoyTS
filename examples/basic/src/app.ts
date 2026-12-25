import { createApp, type Logger, requestLog, routes } from "@soyts/core";
import type { VisitCounter } from "./visits.ts";

export interface Deps {
  greeting: string;
  counter: VisitCounter;
  logger: Logger;
}

const { get, group, socket } = routes();

/** Assembles the app without depending on a platform, so it runs unchanged on all of them. */
export function createBasicApp({ greeting, counter, logger }: Deps) {
  const site = [
    get("/").handle(() => new Response("hello from SoyTS")),
    get("/health").handle(() => new Response("ok")),
    get("/hello/:name").handle((c) => {
      const { name } = c.params;
      return new Response(`${greeting}, ${name} (${counter.next(name)})`);
    }),
    socket("/echo").handle(async (c) => {
      for await (const message of c.socket) await c.socket.send(message);
    }),
  ];
  // Requests that match no route go through these steps too.
  return createApp([group("/", [requestLog({ logger })], site)], { logger });
}
