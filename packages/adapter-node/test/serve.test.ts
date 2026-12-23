import assert from "node:assert/strict";
import { test } from "node:test";
import { serve } from "../src/index.ts";

test("把請求交給 app 並回傳結果", async () => {
  const server = await serve(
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
  try {
    const response = await fetch(server.url, { method: "POST", body: "soy" });
    assert.equal(response.status, 201);
    assert.equal(await response.text(), "soy");
    assert.deepEqual(response.headers.getSetCookie(), ["a=1", "b=2"]);
  } finally {
    await server.stop();
  }
});
