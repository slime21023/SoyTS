import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import type { Job, Logger } from "../src/index.ts";
import { createScheduler } from "../src/service/scheduler.ts";

const minute = 60_000;
const day = 24 * 60 * minute;
const never = new AbortController().signal;

beforeEach(() => {
  jest.useFakeTimers({ now: new Date("2026-12-23T00:00:00Z") });
});
afterEach(() => {
  jest.useRealTimers();
});

/** Lets the scheduling after a job finish. */
async function flush() {
  for (let i = 0; i < 20; i++) await null;
}

async function advance(ms: number) {
  jest.advanceTimersByTime(ms);
  await flush();
}

function recorder(cron: string, timezone?: string) {
  const runs: string[] = [];
  const job: Job = {
    name: "record",
    cron,
    ...(timezone ? { timezone } : {}),
    run: async () => void runs.push(new Date().toISOString()),
  };
  return { job, runs };
}

test("runs repeatedly on schedule, in UTC by default", async () => {
  const { job, runs } = recorder("0 3 * * *");
  const scheduler = createScheduler([job]);
  await scheduler.start?.(never);
  await advance(3 * 60 * minute);
  await advance(day);
  expect(runs).toEqual(["2026-12-23T03:00:00.000Z", "2026-12-24T03:00:00.000Z"]);
  await scheduler.stop?.(never);
});

test("runs in the given time zone", async () => {
  const { job, runs } = recorder("0 9 * * *", "Asia/Taipei");
  const scheduler = createScheduler([job]);
  await scheduler.start?.(never);
  await advance(60 * minute);
  expect(runs).toEqual(["2026-12-23T01:00:00.000Z"]);
  await scheduler.stop?.(never);
});

test("a wait beyond the setTimeout maximum doesn't run early", async () => {
  const { job, runs } = recorder("0 0 1 3 *");
  const scheduler = createScheduler([job]);
  await scheduler.start?.(never);
  await advance(30 * day);
  expect(runs).toEqual([]);
  await advance(38 * day);
  expect(runs).toEqual(["2027-03-01T00:00:00.000Z"]);
  await scheduler.stop?.(never);
});

test("doesn't overlap a run that hasn't finished", async () => {
  let started = 0;
  const finish: Array<() => void> = [];
  const scheduler = createScheduler([
    {
      name: "slow",
      cron: "* * * * *",
      run: () => {
        started++;
        return new Promise((resolve) => finish.push(resolve));
      },
    },
  ]);
  await scheduler.start?.(never);
  await advance(minute);
  await advance(3 * minute);
  expect(started).toBe(1);

  finish[0]?.();
  await flush();
  await advance(minute);
  expect(started).toBe(2);
  finish[1]?.();
  await scheduler.stop?.(never);
});

test("a failed job is logged and runs again next time", async () => {
  const logged: unknown[] = [];
  const logger: Logger = { info() {}, warn() {}, error: (_m, fields) => logged.push(fields) };
  const scheduler = createScheduler(
    [
      {
        name: "broken",
        cron: "* * * * *",
        run: async () => {
          throw new Error("boom");
        },
      },
    ],
    { logger },
  );
  await scheduler.start?.(never);
  await advance(minute);
  await advance(minute);
  expect(logged).toHaveLength(2);
  expect(logged[0]).toMatchObject({ job: "broken" });
  await scheduler.stop?.(never);
});

test("stopping waits for the running job and triggers no more", async () => {
  const signals: AbortSignal[] = [];
  let finish = () => {};
  const scheduler = createScheduler([
    {
      name: "slow",
      cron: "* * * * *",
      run: (signal) => {
        signals.push(signal);
        return new Promise((resolve) => {
          finish = resolve;
        });
      },
    },
  ]);
  await scheduler.start?.(never);
  await advance(minute);

  let stopped = false;
  const stopping = scheduler.stop?.(never).then(() => {
    stopped = true;
  });
  await flush();
  expect(stopped).toBe(false);
  expect(signals[0]?.aborted).toBe(false);

  finish();
  await stopping;
  await advance(5 * minute);
  expect(signals).toHaveLength(1);
});

test("a stop timeout aborts the job's signal", async () => {
  let received: AbortSignal | undefined;
  const scheduler = createScheduler([
    {
      name: "stuck",
      cron: "* * * * *",
      run: (signal) => {
        received = signal;
        return new Promise(() => {});
      },
    },
  ]);
  await scheduler.start?.(never);
  await advance(minute);

  const deadline = new AbortController();
  const stopping = scheduler.stop?.(deadline.signal);
  deadline.abort(new Error("timed out"));
  await expect(stopping).rejects.toThrow("timed out");
  expect(received?.aborted).toBe(true);
});

test.each([
  ["too few fields", "* * *", undefined],
  ["a field for seconds", "* * * * * *", undefined],
  ["a single date", "2027-01-01T00:00:00", undefined],
  ["a value out of range", "99 * * * *", undefined],
  ["a schedule that never runs", "0 0 30 2 *", undefined],
  ["an unknown time zone", "@daily", "Mars/Base"],
])("throws at creation: %s", (_name, cron, timezone) => {
  expect(() => createScheduler([recorder(cron, timezone).job])).toThrow("Invalid schedule");
});

test("a duplicate name throws at creation", () => {
  const { job } = recorder("@daily");
  expect(() => createScheduler([job, job])).toThrow("Duplicate job name");
});
