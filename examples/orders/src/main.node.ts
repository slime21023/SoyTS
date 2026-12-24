import { run } from "@soyts/adapter-node";
import { createJsonLogger } from "@soyts/core";
import { ordersService } from "./service.ts";

await run(ordersService, { logger: createJsonLogger() });
