import assert from "node:assert/strict";
import { connect } from "node:net";
import { test } from "node:test";
import { createServer } from "../src/index.ts";

// fetch() 不能自訂 Host，也會先整理網址，所以直接送原始的請求。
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

test("Host 不能改變 app 看到的路徑", async () => {
  const seen: string[] = [];
  const server = createServer(
    {
      fetch: (request) => {
        seen.push(new URL(request.url).pathname);
        return new Response("ok");
      },
    },
    { port: 0 },
  );
  await server.start();
  try {
    for (const host of ["x/admin#", "x/admin?", "a@b", "bad host", "x:99999", ""]) {
      assert.deepEqual([host, await send(server.url.port, "/public", host)], [host, "400"]);
    }
    for (const host of ["localhost", "example.com:8080", "[::1]:80"]) {
      assert.deepEqual([host, await send(server.url.port, "/public", host)], [host, "200"]);
    }
    assert.deepEqual(seen, ["/public", "/public", "/public"]);
  } finally {
    await server.stop(AbortSignal.timeout(2000));
  }
});

test("拒絕不是路徑的請求目標與反斜線", async () => {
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
