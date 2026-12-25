import { createFetch } from "@soyts/adapter-workers";
import { createApp, createJsonLogger, routes, type Socket, validate } from "@soyts/core";
import * as v from "valibot";

const { socket } = routes();
const Text = v.pipe(v.string(), v.trim(), v.nonEmpty(), v.maxLength(500));

/** 由 main.ts 填入，外部的請求不能直接連到 Durable Object。 */
export const memberHeader = "x-chat-member";

/**
 * 一個聊天室。Workers 的連線不能互相傳訊，除非都在同一個 Durable Object 裡。
 * 成員只存在記憶體，部署新版本時所有連線都會中斷，由前端重連。
 */
export class Room {
  readonly #members = new Set<Socket>();
  readonly #fetch = createFetch(
    createApp(
      [
        socket("/rooms/:id", { maxMessageBytes: 4096 }).handle((c) =>
          this.#join(c.socket, decodeURIComponent(c.request.headers.get(memberHeader) ?? "")),
        ),
      ],
      { logger: createJsonLogger() },
    ),
  );

  fetch(request: Request) {
    return this.#fetch(request);
  }

  async #join(member: Socket, name: string) {
    this.#members.add(member);
    this.#broadcast({ event: "join", name });
    try {
      for await (const message of member) {
        this.#broadcast({ event: "message", name, text: await validate(Text, message) });
      }
    } finally {
      this.#members.delete(member);
      this.#broadcast({ event: "leave", name });
    }
  }

  #broadcast(data: { event: string; name: string; text?: string }) {
    const text = JSON.stringify(data);
    // 不等待，一個成員太慢才不會拖住其他人。
    for (const member of this.#members) void member.send(text);
  }
}
