import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import * as fc from "fast-check";
import { startAll } from "../src/host.ts";
import type { Lifecycle } from "../src/index.ts";

const RUNS = Number(process.env.RUNS ?? 1000);

type Behaviour = "absent" | "ok" | "fail" | "hang";
const starts = fc.constantFrom<Behaviour>("absent", "ok", "ok", "ok", "ok", "fail", "hang");
const stops = fc.constantFrom<Behaviour>("absent", "ok", "ok", "fail", "hang");
const plans = fc.array(fc.record({ start: starts, stop: stops }), { maxLength: 6 });

test("startAll starts in order, stops in reverse, and stops each started part once", async () => {
  const seen = { started: 0, failed: 0 };
  await fc.assert(
    fc.asyncProperty(plans, async (plan) => {
      const log: string[] = [];
      const starting = new AbortController();
      const stopping = new AbortController();
      const never = () => new Promise<void>(() => {});
      const parts = plan.map(({ start, stop }, i) => {
        const part: Lifecycle = {};
        if (start !== "absent") {
          part.start = () => {
            log.push(`start ${i}`);
            if (start === "fail") {
              return Promise.reject(new Error(`start ${i}`));
            }
            if (start === "hang") {
              queueMicrotask(() => starting.abort(new Error(`start ${i}`)));
              return never();
            }
            return Promise.resolve();
          };
        }
        if (stop !== "absent") {
          part.stop = () => {
            log.push(`stop ${i}`);
            if (stop === "fail") return Promise.reject(new Error(`stop ${i}`));
            if (stop === "hang") {
              // Cleanup after a failed start ignores this signal and has its own time limit.
              queueMicrotask(() => stopping.abort(new Error("stop")));
              return never();
            }
            return Promise.resolve();
          };
        }
        return part;
      });

      const broken = plan.findIndex((p) => p.start === "fail" || p.start === "hang");
      const up = plan.map((_, i) => i).slice(0, broken === -1 ? plan.length : broken);
      const expectedStarts = plan
        .map((p, i) => ({ p, i }))
        .filter(({ p, i }) => p.start !== "absent" && (broken === -1 || i <= broken))
        .map(({ i }) => `start ${i}`);
      const expectedStops = up
        .toReversed()
        .filter((i) => plan[i]?.stop !== "absent")
        .map((i) => `stop ${i}`);

      if (broken !== -1) {
        seen.failed++;
        await expect(startAll(parts, starting.signal, { rollbackTimeoutMs: 1 })).rejects.toThrow(
          `start ${broken}`,
        );
        assert.deepEqual(log, [...expectedStarts, ...expectedStops]);
        return;
      }
      seen.started++;
      const running = await startAll(parts, starting.signal);
      const outcome = await running.stop(stopping.signal).then(
        () => "ok",
        (error) => (error instanceof AggregateError ? "failed" : "other"),
      );
      const bad = up.some((i) => plan[i]?.stop === "fail" || plan[i]?.stop === "hang");
      assert.equal(outcome, bad ? "failed" : "ok");
      // A second stop does nothing.
      await running.stop(new AbortController().signal);
      assert.deepEqual(log, [...expectedStarts, ...expectedStops]);
    }),
    { numRuns: RUNS },
  );
  assert.ok(Math.min(seen.started, seen.failed) > RUNS / 10);
}, 60_000);

test("after a failed start, a stuck stop is given up on, and the other parts still stop", async () => {
  const stopped: string[] = [];
  const parts: Lifecycle[] = [
    { stop: async () => void stopped.push("first") },
    { stop: () => new Promise(() => {}) },
    { start: () => Promise.reject(new Error("boom")) },
  ];
  await expect(
    startAll(parts, new AbortController().signal, { rollbackTimeoutMs: 20 }),
  ).rejects.toThrow("boom");
  expect(stopped).toEqual(["first"]);
});
