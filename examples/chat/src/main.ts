import { run } from "@soyts/adapter-bun";
import { createJsonLogger } from "@soyts/core";
import { chatService } from "./service.ts";

await run(chatService, { logger: createJsonLogger() });
