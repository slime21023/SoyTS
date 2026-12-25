import { type DefineService, type Job, type Logger, validate } from "@soyts/core";
import { createBasicApp } from "./app.ts";
import { ConfigSchema } from "./config.ts";
import { memoryCounter } from "./visits.ts";

// Every replica would send the report, so configuration can turn it off.
const dailyReport = (logger: Logger): Job => ({
  name: "daily-report",
  cron: "0 0 * * *",
  run: async () => logger.info("Daily report sent"),
});

export const basicService = (async ({ env, logger }) => {
  const config = await validate(ConfigSchema, env);
  const counter = memoryCounter();
  return {
    app: createBasicApp({ greeting: config.GREETING, counter, logger }),
    // Started in order and stopped in reverse.
    parts: [counter],
    jobs: config.RUN_JOBS ? [dailyReport(logger)] : [],
    port: config.PORT,
    hostname: config.HOST,
    shutdownDelayMs: config.SHUTDOWN_DELAY_MS,
  };
}) satisfies DefineService;
