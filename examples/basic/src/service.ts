import { type DefineService, type Job, type Logger, validate } from "@soyts/core";
import { createBasicApp } from "./app.ts";
import { ConfigSchema } from "./config.ts";
import { memoryCounter } from "./visits.ts";

// 這類工作每個副本都執行的話會重複寄送，所以要能用設定關掉。
const dailyReport = (logger: Logger): Job => ({
  name: "每日報表",
  cron: "0 0 * * *",
  run: async () => logger.info("送出每日報表"),
});

export const basicService = (async ({ env, logger }) => {
  const config = await validate(ConfigSchema, env);
  const counter = memoryCounter();
  return {
    app: createBasicApp({ greeting: config.GREETING, counter, logger }),
    // 依啟動順序排列，關閉時反向。
    parts: [counter],
    jobs: config.RUN_JOBS ? [dailyReport(logger)] : [],
    port: config.PORT,
    hostname: config.HOST,
    shutdownDelayMs: config.SHUTDOWN_DELAY_MS,
  };
}) satisfies DefineService;
