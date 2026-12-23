import {
  createApp,
  createScheduler,
  type Job,
  type Lifecycle,
  type Logger,
  requestLog,
  route,
} from "@soyts/core";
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
  cron: "@daily",
  run: async () => logger.info("送出每日報表"),
});

/** 在這裡組裝 app。不碰特定平台，所以換運行時不必改。 */
export function assemble(config: Config, logger: Logger) {
  const counter = createMemoryCounter();
  const app = createApp({
    logger,
    middleware: [requestLog({ logger })],
    routes: [
      route("GET", "/", () => new Response("hello from SoyTS")),
      route("GET", "/health", () => new Response("ok")),
      route("GET", "/hello/:name", (_request, { name }) => {
        return new Response(`${config.GREETING}, ${name} (${counter.next(name)})`);
      }),
    ],
  });
  // 依啟動順序排列，關閉時反向。
  const parts: Lifecycle[] = [counter];
  if (config.RUN_JOBS) parts.push(createScheduler([dailyReport(logger)], { logger }));
  return { app, parts };
}
