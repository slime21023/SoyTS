import {
  type App,
  createJsonLogger,
  type Lifecycle,
  type Logger,
  type ServeOptions,
  type Server,
  startAll,
  validate,
} from "@soyts/core";
import { createOrdersApp } from "./app.ts";
import { ConfigSchema } from "./config.ts";
import { memoryDatabase } from "./db.ts";
import { exportTelemetry } from "./telemetry.ts";
import { createTokens, hashPassword } from "./token.ts";

export interface Adapter {
  createServer(app: App, options: ServeOptions): Server;
  onShutdownSignal(stop: (signal: AbortSignal) => Promise<void>, options: { logger: Logger }): void;
}

export async function start({ createServer, onShutdownSignal }: Adapter): Promise<void> {
  const config = await validate(ConfigSchema, process.env);
  const logger = createJsonLogger();
  const passwordHash = await hashPassword(config.DEMO_PASSWORD);
  const db = memoryDatabase([
    { id: "u1", name: "ann", role: "user", passwordHash },
    { id: "u2", name: "bob", role: "user", passwordHash },
    { id: "u3", name: "root", role: "admin", passwordHash },
  ]);
  const tokens = await createTokens(
    config.TOKEN_SECRET ?? crypto.randomUUID() + crypto.randomUUID(),
  );

  const server = createServer(createOrdersApp({ db, tokens, logger }), {
    port: config.PORT,
    hostname: config.HOST,
    logger,
  });
  const endpoint = config.OTEL_EXPORTER_OTLP_ENDPOINT;
  const parts: Lifecycle[] = endpoint === undefined ? [] : [exportTelemetry(endpoint, logger)];
  await startAll([...parts, server], AbortSignal.timeout(30_000), {
    onShutdown: (stop) => onShutdownSignal(stop, { logger }),
  });
  logger.info("服務已啟動", { url: server.url.href });
}
