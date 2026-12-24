import { type DefineService, validate } from "@soyts/core";
import { assemble } from "./app.ts";
import { ConfigSchema } from "./config.ts";

export const basicService = (async ({ env, logger }) => {
  const config = await validate(ConfigSchema, env);
  return {
    ...assemble(config, logger),
    port: config.PORT,
    hostname: config.HOST,
    shutdownDelayMs: config.SHUTDOWN_DELAY_MS,
  };
}) satisfies DefineService;
