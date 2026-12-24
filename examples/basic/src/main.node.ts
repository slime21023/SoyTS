import { run } from "@soyts/adapter-node";
import { createJsonLogger } from "@soyts/core";
import { basicService } from "./service.ts";

await run(basicService, { logger: createJsonLogger() });
