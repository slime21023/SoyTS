import { expect, test } from "bun:test";
import { type Host, runOn } from "../src/host.ts";
import { bestEffortStop, type DefineService, type Lifecycle, type Logger } from "../src/index.ts";

const app = { fetch: async () => new Response("ok") };
const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

function fake() {
  const calls: string[] = [];
  let send = () => {};
  const exited = Promise.withResolvers<number>();
  const host: Host = {
    env: { PORT: "1" },
    createServer: () => ({
      url: new URL("http://localhost:1/"),
      start: async () => void calls.push("start:server"),
      stop: async () => void calls.push("stop:server"),
    }),
    onSignal: (listener) => {
      send = listener;
    },
    exit: (code) => {
      calls.push(`exit:${code}`);
      exited.resolve(code);
    },
  };
  const write = (level: string) => (message: string) => void calls.push(`${level}:${message}`);
  const logger: Logger = { info: write("info"), warn: write("warn"), error: write("error") };
  return { host, calls, logger, signal: () => send(), exited: exited.promise };
}
const db = (calls: string[]): Lifecycle => ({
  start: async () => void calls.push("start:db"),
  stop: async () => void calls.push("stop:db"),
});
const stuck: Lifecycle = { start: () => new Promise(() => {}) };

test("starts, gets a signal, and stops in reverse", async () => {
  const f = fake();
  await runOn(f.host, () => ({ app, port: 1, parts: [db(f.calls)] }), f);
  f.signal();
  expect(await f.exited).toBe(0);
  expect(f.calls).toEqual([
    "start:db",
    "start:server",
    "info:Service started",
    "stop:server",
    "stop:db",
    "exit:0",
  ]);
});
test("a configuration error is logged and exits with 1", async () => {
  const f = fake();
  const define: DefineService = async () => {
    throw new Error("PORT");
  };
  await runOn(f.host, define, f);
  expect(f.calls).toEqual(["error:Startup failed", "exit:1"]);
});
test("a startup timeout cleans up and exits with 1", async () => {
  const f = fake();
  const fast = {
    start: (s: AbortSignal) =>
      new Promise<void>((_, r) => s.addEventListener("abort", () => r(s.reason))),
  };
  await runOn(f.host, () => ({ app, port: 1, parts: [db(f.calls), fast], startTimeoutMs: 10 }), f);
  expect(f.calls).toEqual(["start:db", "stop:db", "error:Startup failed", "exit:1"]);
});
test("a signal during startup doesn't wait for the delay", async () => {
  const f = fake();
  const begin = performance.now();
  const running = runOn(
    f.host,
    () => ({
      app,
      port: 1,
      parts: [db(f.calls), stuck],
      shutdownDelayMs: 5_000,
      shutdownTimeoutMs: 30,
    }),
    f,
  );
  await tick(5);
  f.signal();
  expect(await f.exited).toBe(1);
  await running;
  expect(performance.now() - begin).toBeLessThan(1_000);
  expect(f.calls).toContain("stop:db");
  expect(f.calls).not.toContain("start:server");
  expect(f.calls).toContain("warn:Startup was interrupted");
});
test("a signal during define starts no parts", async () => {
  const f = fake();
  const running = runOn(
    f.host,
    async () => {
      await tick(10);
      return { app, port: 1, parts: [db(f.calls)] };
    },
    f,
  );
  f.signal();
  await running;
  expect(f.calls).toEqual(["exit:0"]);
});
test("a signal while serving waits for the delay, and a second one exits at once", async () => {
  const f = fake();
  await runOn(f.host, () => ({ app, port: 1, shutdownDelayMs: 1_000 }), f);
  f.signal();
  await tick(5);
  expect(f.calls).not.toContain("stop:server");
  f.signal();
  expect(await f.exited).toBe(1);
});
test("bestEffortStop only logs a warning after a timeout", async () => {
  const f = fake();
  const part = bestEffortStop(
    { stop: () => new Promise(() => {}) },
    { name: "otel", logger: f.logger, timeoutMs: 10 },
  );
  await runOn(f.host, () => ({ app, port: 1, parts: [part] }), f);
  f.signal();
  expect(await f.exited).toBe(0);
  expect(f.calls).toContain("warn:A part didn't stop cleanly");
});
test("connections that don't end are cut before the deadline, parts still stop, and it exits with 0", async () => {
  const f = fake();
  const host: Host = {
    ...f.host,
    createServer: (...args) => ({
      ...f.host.createServer(...args),
      stop: (signal) =>
        new Promise((resolve) => signal?.addEventListener("abort", () => resolve())),
    }),
  };
  const define = () => ({ app, port: 1, parts: [db(f.calls)], shutdownTimeoutMs: 200 });
  await runOn(host, define, f);
  f.signal();
  expect(await f.exited).toBe(0);
  expect(f.calls.slice(-3)).toEqual([
    "warn:Shutdown cut connections that hadn't finished",
    "stop:db",
    "exit:0",
  ]);
});
