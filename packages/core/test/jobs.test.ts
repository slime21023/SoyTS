import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { type Host, runOn } from "../src/host.ts";
import type { Job, Service } from "../src/index.ts";

const app = { fetch: async () => new Response("ok") };
const second = 1_000;

beforeEach(() => {
  jest.useFakeTimers({ now: new Date("2026-12-23T00:00:50Z") });
});
afterEach(() => {
  jest.useRealTimers();
});

/** Advances in small steps, so that promises between timers settle in order. */
async function advance(ms: number) {
  for (let passed = 0; passed < ms; passed += 100) {
    jest.advanceTimersByTime(100);
    for (let i = 0; i < 40; i++) await null;
  }
}

/** A job that runs every minute, first 10 seconds after startup. */
function setup(run: (signal: AbortSignal) => Promise<void>, options: Partial<Service> = {}) {
  const calls: string[] = [];
  let signal = () => {};
  const host: Host = {
    env: {},
    createServer: () => ({
      url: new URL("http://localhost/"),
      start: async () => void calls.push("start:server"),
      stop: async () => void calls.push("stop:server"),
    }),
    onSignal: (listener) => {
      signal = listener;
    },
    exit: (code) => void calls.push(`exit:${code}`),
  };
  const job: Job = {
    name: "job",
    cron: "* * * * *",
    async run(signal) {
      calls.push("job started");
      await run(signal);
      calls.push("job finished");
    },
  };
  const db = {
    start: async () => void calls.push("start:db"),
    stop: async () => void calls.push("stop:db"),
  };
  const logger = { info() {}, warn() {}, error: (message: string) => void calls.push(message) };
  void runOn(host, () => ({ app, port: 0, parts: [db], jobs: [job], ...options }), { logger });
  return { calls, signal: () => signal() };
}
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

test("shutdown waits for running jobs and stops the parts last", async () => {
  const { calls, signal } = setup(() => sleep(3 * second));
  await advance(11 * second);
  signal();
  await advance(5 * second);
  expect(calls).toEqual([
    "start:db",
    "start:server",
    "job started",
    "stop:server",
    "job finished",
    "stop:db",
    "exit:0",
  ]);
});

test("no jobs start after a signal, not even during the delay", async () => {
  const { calls, signal } = setup(async () => {}, { shutdownDelayMs: 5 * second });
  await advance(8 * second);
  signal();
  await advance(10 * second);
  expect(calls).toEqual(["start:db", "start:server", "stop:server", "stop:db", "exit:0"]);
});

test("a long job is aborted before the deadline, with time to clean up and stop the parts", async () => {
  const { calls, signal } = setup(async (signal) => {
    await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
    await sleep(second);
  });
  await advance(11 * second);
  signal();
  await advance(5 * second);
  expect(calls).not.toContain("job finished");
  await advance(5 * second);
  expect(calls.slice(-3)).toEqual(["job finished", "stop:db", "exit:0"]);
});

test("a job that ignores the signal uses up the time and exits with 1", async () => {
  const { calls, signal } = setup(() => new Promise(() => {}));
  await advance(11 * second);
  signal();
  await advance(9 * second);
  expect(calls.slice(-3)).toEqual(["stop:db", "Shutdown failed", "exit:1"]);
});

test.each([
  ["an invalid cron expression", [{ name: "a", cron: "61 * * * *", run: async () => {} }]],
  ["a duplicate name", ["a", "a"].map((name) => ({ name, cron: "@daily", run: async () => {} }))],
])("starts no parts: %s", async (_name, jobs) => {
  const { calls } = setup(async () => {}, { jobs });
  await advance(second);
  expect(calls).toEqual(["Startup failed", "exit:1"]);
});
