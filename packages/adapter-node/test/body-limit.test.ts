import assert from "node:assert/strict";
import { test } from "node:test";
import { createApp, route, type StandardSchemaV1, validateBody } from "@soyts/core";
import { createServer } from "../src/index.ts";

const anything: StandardSchemaV1 = {
  "~standard": { version: 1, vendor: "test", validate: (value) => ({ value }) },
};
const app = createApp({
  routes: [
    route(
      "POST",
      "/",
      {
        maxBodyBytes: 1024,
        middleware: [validateBody(anything)],
      },
      () => new Response(),
    ),
  ],
});

// 分塊傳送沒有 Content-Length，伺服器讀到一半才發現超過上限。
function chunked(chunks: number): ReadableStream<Uint8Array> {
  const chunk = new Uint8Array(64 * 1024).fill(97);
  let sent = 0;
  return new ReadableStream({
    pull(controller) {
      if (sent++ < chunks) controller.enqueue(chunk);
      else controller.close();
    },
  });
}

test("body 超過上限時用戶端收得到 413", async () => {
  const server = createServer(app, { port: 0 });
  await server.start();
  try {
    for (const body of ["a".repeat(2048), chunked(1), chunked(64)]) {
      const init: RequestInit & { duplex: "half" } = {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
        duplex: "half",
      };
      const response = await fetch(server.url, init);
      assert.equal(response.status, 413);
    }
  } finally {
    await server.stop(AbortSignal.timeout(2000));
  }
});

// 沒讀完的 body 若占住連線，stop() 會一直等下去。
test("body 沒讀完不會拖住關閉", async () => {
  const server = createServer(app, { port: 0 });
  await server.start();
  for (const path of ["/", "/nothing"]) {
    const response = await fetch(new URL(path, server.url), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "a".repeat(8 * 1024 * 1024),
    });
    await response.text();
  }
  const begin = performance.now();
  await server.stop(AbortSignal.timeout(3000));
  assert.ok(performance.now() - begin < 1000);
});
