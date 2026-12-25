import { expect, test } from "bun:test";
import { connect } from "node:net";
import { createServer } from "../src/index.ts";

// These two tests wait longer than Bun's idle timeout of 10 seconds, so they're slow.
test("a handler that runs longer than the idle timeout isn't disconnected", async () => {
  const server = createServer(
    {
      fetch: async () => {
        await Bun.sleep(13_000);
        return new Response("done");
      },
    },
    { port: 0 },
  );
  await server.start();
  try {
    expect(await (await fetch(server.url)).text()).toBe("done");
  } finally {
    await server.stop(AbortSignal.timeout(1000));
  }
}, 30_000);

test("an idle connection still closes after a response", async () => {
  const server = createServer({ fetch: () => new Response("ok") }, { port: 0 });
  await server.start();
  try {
    await new Promise<void>((resolve, reject) => {
      const socket = connect(Number(server.url.port), "localhost", () =>
        socket.write("GET / HTTP/1.1\r\nHost: localhost\r\n\r\n"),
      );
      socket.on("data", () => {});
      socket.on("error", reject);
      socket.on("close", () => resolve());
    });
  } finally {
    await server.stop(AbortSignal.timeout(1000));
  }
}, 30_000);
