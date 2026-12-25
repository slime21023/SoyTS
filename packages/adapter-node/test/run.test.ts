import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { test } from "node:test";

// On Windows, a parent process can't send SIGTERM, so the child process triggers it itself.
function execute(script: string): Promise<{ code: number; output: string }> {
  return new Promise((resolve) => {
    const child = execFile(
      process.execPath,
      ["--input-type=module-typescript", "-e", script],
      { cwd: import.meta.dirname, timeout: 20_000 },
      (_error, output) => resolve({ code: child.exitCode ?? -1, output }),
    );
  });
}

const prelude = `
  import { run } from "../src/index.ts";
  const app = { fetch: async () => new Response("ok") };
  const db = { stop: async () => console.log("db stopped") };
`;

test("stops the parts after a signal and exits with 0", async () => {
  const result = await execute(`${prelude}
  await run(() => ({ app, port: 0, hostname: "127.0.0.1", parts: [db] }));
  process.emit("SIGTERM");
  `);
  assert.equal(result.code, 0);
  assert.match(result.output, /db stopped/);
});

test("a startup timeout stops the started parts and exits with 1", async () => {
  const result = await execute(`${prelude}
  // There are no connections or timers. Only the startup time limit keeps the process alive.
  const stuck = { start: (signal) => new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason));
  }) };
  await run(() => ({ app, port: 0, parts: [db, stuck], startTimeoutMs: 50 }));
  `);
  assert.equal(result.code, 1);
  assert.match(result.output, /db stopped/);
});
