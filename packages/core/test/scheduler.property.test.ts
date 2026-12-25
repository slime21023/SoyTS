import { afterEach, jest, test } from "bun:test";
import assert from "node:assert/strict";
import * as fc from "fast-check";
import { createScheduler } from "../src/service/scheduler.ts";

const RUNS = Number(process.env.RUNS ?? 1000);
const minute = 60_000;
const silent = { info() {}, warn() {}, error() {} };

afterEach(() => {
  jest.useRealTimers();
});

/** Lets the scheduling after a job finish. */
async function flush() {
  for (let i = 0; i < 20; i++) await null;
}

const command = fc.oneof(
  { weight: 2, arbitrary: fc.constant("start" as const) },
  { weight: 4, arbitrary: fc.constant("minute" as const) },
  { weight: 2, arbitrary: fc.constant("finish" as const) },
  { weight: 1, arbitrary: fc.constant("stop" as const) },
  { weight: 1, arbitrary: fc.constant("stopTimeout" as const) },
);

test("for any start, stop, and passing of time, jobs never overlap, never miss a run, and never start after a stop", async () => {
  const seen = { ran: 0, skipped: 0, restartedWhileBusy: 0 };
  await fc.assert(
    fc.asyncProperty(fc.array(command, { minLength: 10, maxLength: 30 }), async (commands) => {
      jest.useFakeTimers({ now: new Date("2026-12-23T00:00:00Z") });
      // The model: whether the scheduler is running, how the current job ends, and how often it
      // should have run.
      let up = false;
      let finish: (() => void) | undefined;
      let runs = 0;
      let expected = 0;
      let overlapped = false;
      const scheduler = createScheduler(
        [
          {
            name: "job",
            cron: "* * * * *",
            run: () => {
              // The scheduler would catch an error thrown here, so remember it instead.
              if (finish) overlapped = true;
              runs++;
              return new Promise<void>((resolve) => {
                finish = () => {
                  finish = undefined;
                  resolve();
                };
              });
            },
          },
        ],
        { logger: silent },
      );
      const stop = async (timeout: boolean) => {
        const deadline = new AbortController();
        const stopping = scheduler.stop?.(deadline.signal).then(
          () => "ok",
          () => "timeout",
        );
        up = false;
        const busy = finish !== undefined;
        if (timeout) deadline.abort(new Error("timed out"));
        else finish?.();
        const outcome = await stopping;
        // If no job is running, either the deadline or completion can come first.
        if (busy || !timeout) assert.equal(outcome, timeout ? "timeout" : "ok");
      };

      for (const name of commands) {
        if (name === "start" && !up) {
          up = true;
          if (finish) seen.restartedWhileBusy++;
          await scheduler.start?.(new AbortController().signal);
        } else if (name === "minute") {
          if (up && !finish) expected++;
          else if (up) seen.skipped++;
          jest.advanceTimersByTime(minute);
        } else if (name === "finish") finish?.();
        else if (name !== "start" && up) await stop(name === "stopTimeout");
        await flush();
        assert.ok(!overlapped, "Job runs overlapped");
        assert.equal(runs, expected);
      }
      seen.ran += runs;
      if (up) await stop(false);
    }),
    { numRuns: RUNS },
  );
  assert.ok(Math.min(...Object.values(seen)) > RUNS / 20, JSON.stringify(seen));
}, 60_000);
