import { type Socket, validate } from "@soyts/core";
import * as v from "valibot";

const Text = v.pipe(v.string(), v.trim(), v.nonEmpty(), v.maxLength(500));

export interface Rooms {
  /** Joins a room until the connection ends. */
  join(id: string, name: string, member: Socket): Promise<void>;
}

/**
 * Keeps members in the memory of this process. With several replicas, members of one room can be
 * connected to different replicas and miss each other's messages. Replace this with an
 * implementation that uses a service such as Redis.
 */
export function memoryRooms(): Rooms {
  const rooms = new Map<string, Set<Socket>>();

  return {
    async join(id, name, member) {
      const members = rooms.get(id) ?? new Set();
      rooms.set(id, members);
      const broadcast = (data: { event: string; name: string; text?: string }) => {
        const text = JSON.stringify(data);
        // Not awaited, so one slow member doesn't hold up the others.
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
