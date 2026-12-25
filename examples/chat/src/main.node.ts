import { run } from "@soyts/adapter-node";
import { createJsonLogger } from "@soyts/core";
import { chatService } from "./service.ts";

await run(chatService, { logger: createJsonLogger() });
