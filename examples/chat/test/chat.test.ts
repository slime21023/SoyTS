import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { dial, handshake } from "@soyts/conformance";

const main = (file: string) => join(import.meta.dir, "..", "src", file);

describe.each([
  ["Bun", [process.execPath, main("main.ts")]],
  ["Node.js", ["node", main("main.node.ts")]],
])("on %s", (_name, command) => {
  let child: Bun.Subprocess<"ignore", "pipe", "inherit">;
  let server: { url: URL };

  beforeAll(async () => {
    child = Bun.spawn(command, {
      env: { ...process.env, PORT: "0", HOST: "127.0.0.1" },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "inherit",
    });
    // The first line says that the service is up.
    const { value } = await child.stdout.getReader().read();
    const { url } = JSON.parse(new TextDecoder().decode(value)) as { url: string };
    server = { url: new URL(url) };
  });

  afterAll(async () => {
    child.kill();
    await child.exited;
  });

  test("members of a room get each other's messages, and other rooms don't", async () => {
    const soy = await dial(server, "/rooms/tea?name=豆");
    await soy.receive(1);
    const other = await dial(server, "/rooms/coffee?name=other");
    const milk = await dial(server, "/rooms/tea?name=milk");
    await milk.receive(1);
    milk.send(" hi ");
    await soy.receive(3);
    milk.close();

    const received = (await soy.receive(4)).map((message) => JSON.parse(message as string));
    expect(received).toEqual([
      { event: "join", name: "豆" },
      { event: "join", name: "milk" },
      { event: "message", name: "milk", text: "hi" },
      { event: "leave", name: "milk" },
    ]);
    expect(await other.receive(1)).toEqual(['{"event":"join","name":"other"}']);

    soy.send("");
    expect(await soy.closed).toBe(1008);
    other.close();
  });

  test("the name, room, and origin are checked before connecting", async () => {
    const attempt = async (path: string, origin?: string) => {
      const headers = { host: server.url.host, ...(origin && { origin }) };
      const { connection, status } = await handshake(server, path, headers);
      connection.destroy();
      return status;
    };
    expect(await attempt("/rooms/tea?name=a")).toBe(101);
    expect(await attempt("/rooms/tea")).toBe(422);
    expect(await attempt("/rooms/TEA?name=a")).toBe(422);
    expect(await attempt("/rooms/tea?name=a", "https://evil.test")).toBe(403);
    expect((await fetch(new URL("/rooms/tea?name=a", server.url))).status).toBe(426);
  });
});
