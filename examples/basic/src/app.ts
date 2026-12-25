import { createApp, type Logger, requestLog, routes } from "@soyts/core";
import type { VisitCounter } from "./visits.ts";

export interface Deps {
  greeting: string;
  counter: VisitCounter;
  logger: Logger;
}

const { get, group, socket } = routes();

/** 在這裡組裝 app。不碰特定平台，所以換運行時不必改。 */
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
  // group("/") 底下的每個請求都會經過這些步驟，包含找不到路由的請求。
  return createApp([group("/", [requestLog({ logger })], site)], { logger });
}
