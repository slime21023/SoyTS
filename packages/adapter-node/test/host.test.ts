import assert from "node:assert/strict";
import { connect } from "node:net";
import { test } from "node:test";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { behindProxy, createApp, routes } from "@soyts/core";
import { createServer } from "../src/index.ts";

// fetch() can't set Host and normalizes the URL, so this sends a raw request.
function send(port: string, target: string, host: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(Number(port), "localhost", () =>
      socket.write(`GET ${target} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`),
    );
    let data = "";
    socket.on("data", (chunk) => {
      data += chunk;
    });
    socket.on("error", reject);
    socket.on("close", () => resolve(data.slice(9, 12)));
  });
}

test("rejects request targets that aren't paths, and backslashes", async () => {
  const server = createServer({ fetch: () => new Response("ok") }, { port: 0 });
  await server.start();
  try {
    for (const target of ["http://evil/admin", "*", "/public\\..\\admin"]) {
      assert.equal(await send(server.url.port, target, "localhost"), "400", target);
    }
  } finally {
    await server.stop(AbortSignal.timeout(2000));
  }
});

test("a disconnect during a stream aborts c.signal even after garbage collection", async () => {
  setFlagsFromString("--expose-gc");
  const gc = runInNewContext("gc") as () => void;
  const { get } = routes();
  let aborted = 0;
  const app = createApp([
    get("/").handle((c) => {
      c.signal.addEventListener("abort", () => aborted++);
      return new Response(
        new ReadableStream({ start: (controller) => controller.enqueue(new Uint8Array(1)) }),
      );
    }),
  ]);
  const server = createServer(behindProxy(app, { hops: 1 }), { port: 0 });
  await server.start();
  try {
    const client = new AbortController();
    // behindProxy creates another Request if the protocol differs.
    const proxied = { "x-forwarded-for": "203.0.113.7", "x-forwarded-proto": "https" };
    const responses = [];
    for (const headers of [{}, proxied]) {
      responses.push(await fetch(server.url, { signal: client.signal, headers }));
    }
    for (let i = 0; i < 5; i++) {
      gc();
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    client.abort();
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(aborted, responses.length);
  } finally {
    await server.stop(AbortSignal.timeout(2000));
  }
});
