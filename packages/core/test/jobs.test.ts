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
      calls.push("job 開始");
      await run(signal);
      calls.push("job 結束");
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

test("關閉時等執行中的 job，元件最後才關閉", async () => {
  const { calls, signal } = setup(() => sleep(3 * second));
  await advance(11 * second);
  signal();
  await advance(5 * second);
  expect(calls).toEqual([
    "start:db",
    "start:server",
    "job 開始",
    "stop:server",
    "job 結束",
    "stop:db",
    "exit:0",
  ]);
});

test("收到訊號後不再觸發，包含 delay 期間", async () => {
  const { calls, signal } = setup(async () => {}, { shutdownDelayMs: 5 * second });
  await advance(8 * second);
  signal();
  await advance(10 * second);
  expect(calls).toEqual(["start:db", "start:server", "stop:server", "stop:db", "exit:0"]);
});

test("跑太久的 job 在期限前中止，還有時間收尾和關閉元件", async () => {
  const { calls, signal } = setup(async (signal) => {
    await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
    await sleep(second);
  });
  await advance(11 * second);
  signal();
  await advance(5 * second);
  expect(calls).not.toContain("job 結束");
  await advance(5 * second);
  expect(calls.slice(-3)).toEqual(["job 結束", "stop:db", "exit:0"]);
});

test("不理會 signal 的 job 用完期限，代碼 1", async () => {
  const { calls, signal } = setup(() => new Promise(() => {}));
  await advance(11 * second);
  signal();
  await advance(9 * second);
  expect(calls.slice(-3)).toEqual(["stop:db", "關閉失敗", "exit:1"]);
});

test.each([
  ["cron 寫錯", [{ name: "a", cron: "61 * * * *", run: async () => {} }]],
  ["名稱重複", ["a", "a"].map((name) => ({ name, cron: "@daily", run: async () => {} }))],
])("%s時不啟動任何元件", async (_name, jobs) => {
  const { calls } = setup(async () => {}, { jobs });
  await advance(second);
  expect(calls).toEqual(["啟動失敗", "exit:1"]);
});
