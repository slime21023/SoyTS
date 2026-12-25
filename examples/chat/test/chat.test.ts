import { afterAll, beforeAll, expect, test } from "bun:test";
import { join } from "node:path";
import { dial, handshake } from "@soyts/conformance";
import { type RunningWorker, startWorker } from "@soyts/conformance/worker";

let worker: RunningWorker;
let server: { url: URL };

beforeAll(async () => {
  worker = await startWorker(join(import.meta.dir, "..", "wrangler.jsonc"));
  server = { url: new URL(worker.url) };
}, 60_000);

afterAll(() => worker?.stop());

test("同一個聊天室的成員收得到彼此的訊息，其他聊天室收不到", async () => {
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

test("連線前檢查名稱、聊天室與來源", async () => {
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
