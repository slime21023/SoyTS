import assert from "node:assert/strict";
import { test } from "node:test";
import { createApp, route } from "@soyts/core";
import { createServer } from "../src/index.ts";

test("用戶端中斷時中止 request.signal", async () => {
  const started = Promise.withResolvers<void>();
  const aborted = Promise.withResolvers<boolean>();
  const app = createApp({
    routes: [
      route("GET", "/", (request) => {
        started.resolve();
        request.signal.addEventListener("abort", () => aborted.resolve(true));
        return new Promise<Response>(() => {});
      }),
    ],
    timeoutMs: 5000,
  });
  const server = createServer(app, { port: 0 });
  await server.start();
  try {
    const client = new AbortController();
    const pending = fetch(server.url, { signal: client.signal }).catch(() => "aborted");
    await started.promise;
    client.abort();
    const timeout = new Promise<boolean>((resolve) => setTimeout(resolve, 1000, false).unref());
    assert.equal(await Promise.race([aborted.promise, timeout]), true);
    await pending;
  } finally {
    await server.stop(AbortSignal.timeout(500));
  }
});
