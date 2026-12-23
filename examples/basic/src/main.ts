import { createServer, onShutdownSignal } from "@soyts/adapter-bun";
import { createJsonLogger, startAll, validate } from "@soyts/core";
import { assemble } from "./app.ts";
import { ConfigSchema } from "./config.ts";

const config = await validate(ConfigSchema, process.env);
const logger = createJsonLogger();
const { app, parts } = assemble(config, logger);

const server = createServer(app, { port: config.PORT });
// 服務放最後：相依的元件都好了才接請求，關閉時最先停。
const running = await startAll([...parts, server], AbortSignal.timeout(30_000));
// 先註冊訊號處理，再宣告已啟動。否則部署工具看到訊息就送訊號時，程序會直接被終止。
onShutdownSignal((signal) => running.stop(signal), {
  delayMs: config.SHUTDOWN_DELAY_MS,
  logger,
});
logger.info("服務已啟動", { url: server.url.href });
