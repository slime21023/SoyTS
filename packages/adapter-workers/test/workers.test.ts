import { afterAll, beforeAll, expect, test } from "bun:test";
import { join } from "node:path";
import { dial, handshake } from "@soyts/conformance";
import { type RunningWorker, startWorker } from "@soyts/conformance/worker";

let worker: RunningWorker;
let server: { url: URL };

beforeAll(async () => {
  worker = await startWorker(join(import.meta.dir, "worker", "wrangler.jsonc"));
  server = { url: new URL(worker.url) };
}, 60_000);

afterAll(() => worker?.stop());

test("the address comes from CF-Connecting-IP", async () => {
  const response = await fetch(server.url, { headers: { "cf-connecting-ip": "203.0.113.7" } });
  expect(await response.text()).toBe("203.0.113.7");
});

test("sends and receives text and binary messages, and closes when the handler returns", async () => {
  const client = await dial(server, "/echo");
  const messages = ["茶 🍵", new Uint8Array([0, 255]), ""];
  for (const message of [...messages, "bye"]) client.send(message);
  expect(await client.receive(3)).toEqual(messages);
  expect(await client.closed).toBe(1000);
});

test("the handshake goes through guards and the origin check, and a rejection is a normal HTTP response", async () => {
  const attempt = async (path: string, headers?: Record<string, string>) => {
    const { connection, status, head } = await handshake(server, path, headers);
    connection.destroy();
    expect(head).toMatch(/\r\nx-request-id: \S+\r\n/);
    return status;
  };
  const { host } = server.url;
  expect(await attempt("/guarded/echo", { host })).toBe(401);
  expect(await attempt("/guarded/echo?token", { host })).toBe(101);
  expect(await attempt("/echo", { host, origin: `http://${host}` })).toBe(101);
  expect(await attempt("/echo", { host, origin: "https://evil.test" })).toBe(403);
  expect(await attempt("/nothing", { host })).toBe(404);
  expect(await attempt("/", { host })).toBe(200);
  expect((await fetch(new URL("/echo", server.url))).status).toBe(426);
});

test("connects through behindProxy and answers with the first subprotocol", async () => {
  const { connection, status, head } = await handshake(server, "/echo", {
    "x-forwarded-for": "203.0.113.7",
    "x-forwarded-proto": "https",
    "sec-websocket-protocol": "chat, other",
  });
  connection.destroy();
  expect(status).toBe(101);
  expect(head).toMatch(/\r\nsec-websocket-protocol: chat\r\n/);
});

test("close codes are the same as on other platforms", async () => {
  const codeOf = async (path: string, message?: string) => {
    const client = await dial(server, path);
    if (message !== undefined) client.send(message);
    return client.closed;
  };
  expect(await codeOf("/fail")).toBe(1011);
  expect(await codeOf("/refuse")).toBe(1008);
  expect(await codeOf("/close")).toBe(4001);
  expect(await codeOf("/small", "12345678901")).toBe(1009);
});

test("a slow handler loses no messages, but too many pending ones close with 1008", async () => {
  const steady = await dial(server, "/steady");
  for (let i = 0; i < 4; i++) steady.send("y".repeat(1000));
  expect(await steady.receive(4)).toEqual(["0 1000", "1 1000", "2 1000", "3 1000"]);
  steady.close();

  const slow = await dial(server, "/slow");
  for (let i = 0; i < 5; i++) slow.send("y".repeat(1000));
  expect(await slow.closed).toBe(1008);
});

test("after a disconnect, the loop ends, c.signal aborts, and cleanup finishes", async () => {
  const client = await dial(server, "/leave?closed");
  client.close();
  expect(await client.closed).toBeOneOf([1000, 1005]);
  await worker.waitFor(/cleaned \?closed true/);

  const { connection } = await handshake(server, "/leave?dropped");
  connection.destroy();
  await worker.waitFor(/cleaned \?dropped true/);
});

test("a handler that keeps sending notices a disconnect", async () => {
  const client = await dial(server, "/flood");
  await client.receive(1);
  client.close();
  await worker.waitFor(/flood stopped true/);
});

test("an error in the middle of SSE goes to the app's logger", async () => {
  const response = await fetch(new URL("/broken-events", server.url));
  await response.text().catch(() => {});
  await worker.waitFor(/Failed to send response \/broken-events/);
});
