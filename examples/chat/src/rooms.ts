import { type Socket, validate } from "@soyts/core";
import * as v from "valibot";

const Text = v.pipe(v.string(), v.trim(), v.nonEmpty(), v.maxLength(500));

export interface Rooms {
  /** 加入聊天室，直到連線結束。 */
  join(id: string, name: string, member: Socket): Promise<void>;
}

/**
 * 成員只存在這個程序的記憶體。多個副本時，同一間的成員可能連到不同副本而收不到彼此的訊息，
 * 要換成透過 Redis 這類服務傳遞的實作。
 */
export function memoryRooms(): Rooms {
  const rooms = new Map<string, Set<Socket>>();

  return {
    async join(id, name, member) {
      const members = rooms.get(id) ?? new Set();
      rooms.set(id, members);
      const broadcast = (data: { event: string; name: string; text?: string }) => {
        const text = JSON.stringify(data);
        // 不等待，一個成員太慢才不會拖住其他人。
        for (const other of members) void other.send(text);
      };

      members.add(member);
      broadcast({ event: "join", name });
      try {
        for await (const message of member) {
          broadcast({ event: "message", name, text: await validate(Text, message) });
        }
      } finally {
        members.delete(member);
        if (members.size === 0) rooms.delete(id);
        broadcast({ event: "leave", name });
      }
    },
  };
}
