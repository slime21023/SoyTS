import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "../src/index.ts";

test("把請求交給 app 並回傳結果", async () => {
  const server = createServer(
    {
      fetch: async (request) =>
        new Response(await request.text(), {
          status: 201,
          headers: [
            ["set-cookie", "a=1"],
            ["set-cookie", "b=2"],
          ],
        }),
    },
    { port: 0 },
  );
  await server.start();
  try {
    const response = await fetch(server.url, { method: "POST", body: "soy" });
    assert.equal(response.status, 201);
    assert.equal(await response.text(), "soy");
    assert.deepEqual(response.headers.getSetCookie(), ["a=1", "b=2"]);
  } finally {
    await server.stop();
  }
});

test("關閉逾時會中斷卡住的請求", async () => {
  const started = Promise.withResolvers<void>();
  const server = createServer(
    {
      fetch: () => {
        started.resolve();
        return new Promise<Response>(() => {});
      },
    },
    { port: 0 },
  );
  await server.start();
  const pending = fetch(server.url).then(
    () => "responded",
    () => "aborted",
  );
  await started.promise;
  await server.stop(AbortSignal.timeout(50));
  assert.equal(await pending, "aborted");
});
