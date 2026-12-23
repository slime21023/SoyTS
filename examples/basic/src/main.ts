import { createServer, onShutdownSignal } from "@soyts/adapter-bun";
import { startAll, validate } from "@soyts/core";
import { assemble } from "./app.ts";
import { ConfigSchema } from "./config.ts";

const config = await validate(ConfigSchema, process.env);
const { app, parts } = assemble(config);

const server = createServer(app, { port: config.PORT });
// 服務放最後：相依的元件都好了才接請求，關閉時最先停。
const running = await startAll([...parts, server], AbortSignal.timeout(30_000));
console.log(server.url.href);

onShutdownSignal((signal) => running.stop(signal));
