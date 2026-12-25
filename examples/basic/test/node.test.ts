import { expect, test } from "bun:test";
import { join } from "node:path";
import { echo } from "./echo.ts";

test("the same app runs on Node.js", async () => {
  const child = Bun.spawn(["node", join(import.meta.dir, "..", "src", "main.node.ts")], {
    env: { ...process.env, PORT: "0", HOST: "127.0.0.1" },
    stdout: "pipe",
  });
  try {
    const reader = child.stdout.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    const { url } = JSON.parse(first) as { url: string };

    const greeting = await fetch(new URL("/hello/soy", url));
    expect(await greeting.text()).toBe("hello, soy (1)");
    expect(await echo(url, "hi")).toBe("hi");

    // On Windows, a parent process can't send SIGTERM.
    if (process.platform !== "win32") {
      child.kill("SIGTERM");
      expect(await child.exited).toBe(0);
    }
  } finally {
    child.kill();
    await child.exited;
  }
});
