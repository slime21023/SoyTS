import { expect, test } from "bun:test";
import { join } from "node:path";
import { echo } from "./echo.ts";

const executable = join(
  import.meta.dir,
  "..",
  "dist",
  process.platform === "win32" ? "basic.exe" : "basic",
);

test("the executable answers requests", async () => {
  const child = Bun.spawn([executable], { env: { ...process.env, PORT: "0" }, stdout: "pipe" });
  try {
    const { value } = await child.stdout.getReader().read();
    const { url } = JSON.parse(new TextDecoder().decode(value)) as { url: string };
    const response = await fetch(url);
    expect(await response.text()).toBe("hello from SoyTS");
    const greeting = await fetch(new URL("/hello/soy", url));
    expect(await greeting.text()).toBe("hello, soy (1)");
    expect(greeting.headers.get("x-request-id")).toBeTruthy();
    expect(await echo(url, "hi")).toBe("hi");
  } finally {
    child.kill();
    await child.exited;
  }
});

test("invalid configuration stops startup and prints the field names without values", async () => {
  const child = Bun.spawn([executable], {
    env: { ...process.env, PORT: "s3cret-value" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const output =
    (await new Response(child.stdout).text()) + (await new Response(child.stderr).text());
  expect(await child.exited).not.toBe(0);
  expect(output).toContain("PORT");
  expect(output).not.toContain("s3cret-value");
});

// On Windows, a parent process can't send these signals.
test.skipIf(process.platform === "win32").each(["SIGINT", "SIGTERM"] as const)(
  "shuts down cleanly after %s",
  async (signal) => {
    const child = Bun.spawn([executable], { env: { ...process.env, PORT: "0" }, stdout: "pipe" });
    // The first line of output means that the service is up. The signal handlers must be registered
    // by then.
    await child.stdout.getReader().read();
    child.kill(signal);
    // Without a signal handler, the process would be killed, and the code wouldn't be 0.
    expect(await child.exited).toBe(0);
  },
);
