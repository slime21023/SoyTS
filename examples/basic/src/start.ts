import {
  type App,
  createJsonLogger,
  type ServeOptions,
  type Server,
  startAll,
  validate,
} from "@soyts/core";
import { assemble } from "./app.ts";
import { ConfigSchema } from "./config.ts";

/** adapter 提供的兩個函式。換運行時只需要換這個。 */
export interface Adapter {
  createServer(app: App, options: ServeOptions): Server;
  onShutdownSignal(
    stop: (signal: AbortSignal) => Promise<void>,
    options: { delayMs: number; logger: ReturnType<typeof createJsonLogger> },
  ): void;
}

export async function start({ createServer, onShutdownSignal }: Adapter): Promise<void> {
  const config = await validate(ConfigSchema, process.env);
  const logger = createJsonLogger();
  const { app, parts } = assemble(config, logger);

  const server = createServer(app, {
    port: config.PORT,
    logger,
    ...(config.HOST === undefined ? {} : { hostname: config.HOST }),
  });
  // 服務放最後：相依的元件都好了才接請求，關閉時最先停。
  await startAll([...parts, server], AbortSignal.timeout(30_000), {
    // 啟動之前就註冊，啟動到一半收到訊號時，已啟動的元件也會關閉。
    onShutdown: (stop) => onShutdownSignal(stop, { delayMs: config.SHUTDOWN_DELAY_MS, logger }),
  });
  logger.info("服務已啟動", { url: server.url.href });
}
