import { expect, test } from "bun:test";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const executable = join(root, "dist", process.platform === "win32" ? "orders.exe" : "orders");

const commands: [string, string[]][] = [
  ["AOT executable", [executable]],
  ["Node.js", ["node", join(root, "src", "main.node.ts")]],
];

test.each(commands)("%s: sign in, place an order, and read it", async (_name, command) => {
  const child = Bun.spawn(command, {
    env: { ...process.env, PORT: "0", DEMO_PASSWORD: "pw" },
    stdout: "pipe",
  });
  try {
    const { value } = await child.stdout.getReader().read();
    const { url } = JSON.parse(new TextDecoder().decode(value)) as { url: string };
    const post = (path: string, data: unknown, token?: string) =>
      fetch(new URL(path, url), {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(data),
      });
    const { token } = (await (await post("/login", { name: "ann", password: "pw" })).json()) as {
      token: string;
    };
    expect((await post("/orders", { item: "tea", quantity: 1 }, token)).status).toBe(201);
    const documented = await fetch(new URL("/openapi.json", url));
    expect(await documented.json()).toMatchObject({ paths: { "/orders/{id}": {} } });
    const list = await fetch(new URL("/orders", url), {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(((await list.json()) as unknown[]).length).toBe(1);
  } finally {
    child.kill();
    await child.exited;
  }
});

// Windows has no SIGTERM, so there's no clean shutdown to test.
test.skipIf(process.platform === "win32").each(commands)(
  "%s: sends all traces and metrics before it exits",
  async (_name, command) => {
    const received = new Map<string, string>();
    const collector = Bun.serve({
      port: 0,
      async fetch(request) {
        received.set(new URL(request.url).pathname, await request.text());
        return Response.json({});
      },
    });
    const child = Bun.spawn(command, {
      env: { ...process.env, PORT: "0", OTEL_EXPORTER_OTLP_ENDPOINT: collector.url.href },
      stdout: "pipe",
    });
    try {
      const { value } = await child.stdout.getReader().read();
      const { url } = JSON.parse(new TextDecoder().decode(value)) as { url: string };
      const traceId = "0af7651916cd43dd8448eb211c80319c";
      await fetch(new URL("/orders/1", url), {
        headers: { traceparent: `00-${traceId}-b7ad6b7169203331-01` },
      });
      child.kill("SIGTERM");
      expect(await child.exited).toBe(0);
      expect(received.get("/v1/traces")).toContain(traceId);
      expect(received.get("/v1/traces")).toContain("GET /orders/:id");
      expect(received.get("/v1/metrics")).toContain("http.server.request.duration");
    } finally {
      child.kill();
      await collector.stop(true);
    }
  },
);
