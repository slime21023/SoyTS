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

test("預設用 UTC，依時間重複執行", async () => {
  const { job, runs } = recorder("0 3 * * *");
  const scheduler = createScheduler([job]);
  await scheduler.start?.(never);
  await advance(3 * 60 * minute);
  await advance(day);
  expect(runs).toEqual(["2026-12-23T03:00:00.000Z", "2026-12-24T03:00:00.000Z"]);
  await scheduler.stop?.(never);
});

test("依指定的時區執行", async () => {
  const { job, runs } = recorder("0 9 * * *", "Asia/Taipei");
  const scheduler = createScheduler([job]);
  await scheduler.start?.(never);
  await advance(60 * minute);
  expect(runs).toEqual(["2026-12-23T01:00:00.000Z"]);
  await scheduler.stop?.(never);
});

test("超過 setTimeout 上限的等待不會提早執行", async () => {
  const { job, runs } = recorder("0 0 1 3 *");
  const scheduler = createScheduler([job]);
  await scheduler.start?.(never);
  await advance(30 * day);
  expect(runs).toEqual([]);
  await advance(38 * day);
  expect(runs).toEqual(["2027-03-01T00:00:00.000Z"]);
  await scheduler.stop?.(never);
});

test("上一次還沒跑完就不重疊執行", async () => {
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

test("job 失敗寫 log，下次照常執行", async () => {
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

test("關閉時等執行中的 job 跑完，之後不再觸發", async () => {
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

test("關閉逾時會中止 job 的 signal", async () => {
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
  deadline.abort(new Error("逾時"));
  await expect(stopping).rejects.toThrow("逾時");
  expect(received?.aborted).toBe(true);
});

test.each([
  ["欄位太少", "* * *", undefined],
  ["秒級寫法", "* * * * * *", undefined],
  ["單次日期", "2027-01-01T00:00:00", undefined],
  ["超出範圍", "99 * * * *", undefined],
  ["永遠不會觸發", "0 0 30 2 *", undefined],
  ["時區寫錯", "@daily", "Mars/Base"],
])("%s在建立時丟出錯誤", (_name, cron, timezone) => {
  expect(() => createScheduler([recorder(cron, timezone).job])).toThrow("排程無效");
});

test("名稱重複在建立時丟出錯誤", () => {
  const { job } = recorder("@daily");
  expect(() => createScheduler([job, job])).toThrow("名稱重複");
});
