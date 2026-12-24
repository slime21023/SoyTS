import { run } from "@soyts/adapter-bun";
import { createJsonLogger } from "@soyts/core";
import { ordersService } from "./service.ts";

await run(ordersService, { logger: createJsonLogger() });
