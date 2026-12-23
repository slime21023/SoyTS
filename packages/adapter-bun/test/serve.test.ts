import { expect, test } from "bun:test";
import { createServer } from "../src/index.ts";

test("把請求交給 app 並回傳結果", async () => {
  const server = createServer(
    { fetch: async (request) => new Response(await request.text(), { status: 201 }) },
    { port: 0 },
  );
  await server.start();
  try {
    const response = await fetch(server.url, { method: "POST", body: "soy" });
    expect(response.status).toBe(201);
    expect(await response.text()).toBe("soy");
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
  expect(await pending).toBe("aborted");
});

test("直接回傳請求的 body 時內容完整", async () => {
  const server = createServer({ fetch: (request) => new Response(request.body) }, { port: 0 });
  await server.start();
  try {
    const sent = "a".repeat(4 * 1024 * 1024);
    const response = await fetch(server.url, { method: "POST", body: sent });
    expect((await response.text()).length).toBe(sent.length);
  } finally {
    await server.stop(AbortSignal.timeout(2000));
  }
});
