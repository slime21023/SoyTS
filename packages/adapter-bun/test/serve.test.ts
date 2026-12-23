import { expect, test } from "bun:test";
import { serve } from "../src/index.ts";

test("把請求交給 app 並回傳結果", async () => {
  const server = serve(
    { fetch: async (request) => new Response(await request.text(), { status: 201 }) },
    { port: 0 },
  );
  try {
    const response = await fetch(server.url, { method: "POST", body: "soy" });
    expect(response.status).toBe(201);
    expect(await response.text()).toBe("soy");
  } finally {
    await server.stop();
  }
});
