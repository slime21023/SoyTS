import { createApp, type Job, type Lifecycle, type Logger, requestLog, routes } from "@soyts/core";
import type { Config } from "./config.ts";

/** app 需要的能力用 interface 描述，實作可以替換。 */
export interface VisitCounter extends Lifecycle {
  next(name: string): number;
}

function createMemoryCounter(): VisitCounter {
  const visits = new Map<string, number>();
  return {
    next(name) {
      const count = (visits.get(name) ?? 0) + 1;
      visits.set(name, count);
      return count;
    },
    stop: async () => visits.clear(),
  };
}

// 這類工作每個副本都執行的話會重複寄送，所以要能用設定關掉。
const dailyReport = (logger: Logger): Job => ({
  name: "每日報表",
  cron: "0 0 * * *",
  run: async () => logger.info("送出每日報表"),
});

const { get, group, socket } = routes();

/** 在這裡組裝 app。不碰特定平台，所以換運行時不必改。 */
export function assemble(config: Config, logger: Logger) {
  const counter = createMemoryCounter();
  const site = [
    get("/").handle(() => new Response("hello from SoyTS")),
    get("/health").handle(() => new Response("ok")),
    get("/hello/:name").handle((c) => {
      const { name } = c.params;
      return new Response(`${config.GREETING}, ${name} (${counter.next(name)})`);
    }),
    // Workers 還不支援，會回 501。
    socket("/echo").handle(async (c) => {
      for await (const message of c.socket) await c.socket.send(message);
    }),
  ];
  const app = createApp(
    // group("/") 底下的每個請求都會經過這些步驟，包含找不到路由的請求。
    [group("/", [requestLog({ logger })], site)],
    { logger },
  );
  // 依啟動順序排列，關閉時反向。
  return { app, parts: [counter], jobs: config.RUN_JOBS ? [dailyReport(logger)] : [] };
}
