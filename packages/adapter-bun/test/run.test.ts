import { expect, test } from "bun:test";

// On Windows, a parent process can't send SIGTERM, so the child process triggers it itself.
async function execute(script: string) {
  const child = Bun.spawn([process.execPath, "-e", script], {
    cwd: import.meta.dir,
    stdout: "pipe",
    stderr: "ignore",
  });
  const output = await new Response(child.stdout).text();
  return { code: await child.exited, output };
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
  expect(result.code).toBe(0);
  expect(result.output).toContain("db stopped");
});

test("a startup timeout stops the started parts and exits with 1", async () => {
  const result = await execute(`${prelude}
  // There are no connections or timers. Only the startup time limit keeps the process alive.
  const stuck = { start: (signal) => new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason));
  }) };
  await run(() => ({ app, port: 0, parts: [db, stuck], startTimeoutMs: 50 }));
  `);
  expect(result.code).toBe(1);
  expect(result.output).toContain("db stopped");
});
