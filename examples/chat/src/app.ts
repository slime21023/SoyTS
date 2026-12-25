import { createApp, type Logger, requestLog, routes } from "@soyts/core";
import * as v from "valibot";
import type { Rooms } from "./rooms.ts";

const { group, socket } = routes();
const Member = v.object({ name: v.pipe(v.string(), v.minLength(1), v.maxLength(30)) });
const RoomId = v.object({ id: v.pipe(v.string(), v.regex(/^[a-z\d-]{1,40}$/)) });

export function createChatApp({ rooms, logger }: { rooms: Rooms; logger: Logger }) {
  const site = [
    // This example trusts `name`. In a real service, add a guard to the group and use the identity
    // it returns.
    socket("/rooms/:id", { maxMessageBytes: 4096 })
      .pathParams(RoomId)
      .query(Member)
      .handle((c) => rooms.join(c.pathParams.id, c.query.name, c.socket)),
  ];
  return createApp([group("/", [requestLog({ logger })], site)], { logger });
}
