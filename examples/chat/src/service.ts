import { type DefineService, validate } from "@soyts/core";
import * as v from "valibot";
import { createChatApp } from "./app.ts";
import { memoryRooms } from "./rooms.ts";

const ConfigSchema = v.object({
  PORT: v.pipe(v.optional(v.string(), "3000"), v.transform(Number), v.integer(), v.minValue(0)),
  HOST: v.optional(v.string()),
});

export const chatService = (async ({ env, logger }) => {
  const config = await validate(ConfigSchema, env);
  return {
    app: createChatApp({ rooms: memoryRooms(), logger }),
    port: config.PORT,
    hostname: config.HOST,
  };
}) satisfies DefineService;
