import { env } from "cloudflare:workers";
import { createFetch } from "@soyts/adapter-workers";
import { createApp, createJsonLogger, requestLog, routes } from "@soyts/core";
import * as v from "valibot";
import { memberHeader } from "./room.ts";

export { Room } from "./room.ts";

const logger = createJsonLogger();
const { get, group } = routes();
const Member = v.object({ name: v.pipe(v.string(), v.minLength(1), v.maxLength(30)) });
// 每個名稱都會建立一個 Durable Object，所以限制格式。
const RoomId = v.object({ id: v.pipe(v.string(), v.regex(/^[a-z\d-]{1,40}$/)) });

const site = [
  // 握手和它的檢查由聊天室的 socket 路由完成，這裡只決定誰能連到哪一間。
  // 範例直接相信 name。正式的服務要在 group 放驗證身分的 guard，改用它的結果。
  get("/rooms/:id", { hidden: true })
    .pathParams(RoomId)
    .query(Member)
    .handle((c) => {
      const headers = new Headers(c.request.headers);
      headers.set(memberHeader, encodeURIComponent(c.query.name));
      headers.set("x-request-id", c.requestId);
      return env.ROOMS.getByName(c.params.id).fetch(new Request(c.request, { headers }));
    }),
];

export default {
  fetch: createFetch(createApp([group("/", [requestLog({ logger })], site)], { logger })),
};
