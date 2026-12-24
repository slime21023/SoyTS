import { expect, test } from "bun:test";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const executable = join(root, "dist", process.platform === "win32" ? "orders.exe" : "orders");

test.each([
  ["AOT 執行檔", [executable]],
  ["Node.js", ["node", join(root, "src", "main.node.ts")]],
])("%s：登入、下單、查詢", async (_name, command) => {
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
    const list = await fetch(new URL("/orders", url), {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(((await list.json()) as unknown[]).length).toBe(1);
  } finally {
    child.kill();
    await child.exited;
  }
});
