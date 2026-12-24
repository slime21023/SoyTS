import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import * as fc from "fast-check";
import { type Lifecycle, startAll } from "../src/index.ts";

const RUNS = Number(process.env.RUNS ?? 1000);

type Behaviour = "absent" | "ok" | "fail" | "hang";
const starts = fc.constantFrom<Behaviour>("absent", "ok", "ok", "ok", "ok", "fail", "hang");
const stops = fc.constantFrom<Behaviour>("absent", "ok", "ok", "fail", "hang");
const plans = fc.array(fc.record({ start: starts, stop: stops }), { maxLength: 6 });

test("startAll 依序啟動、反向關閉，每個啟動成功的元件只關一次", async () => {
  const seen = { started: 0, failed: 0 };
  await fc.assert(
    fc.asyncProperty(plans, async (plan) => {
      const log: string[] = [];
      const starting = new AbortController();
      const stopping = new AbortController();
      let rollingBack = false;
      const never = () => new Promise<void>(() => {});
      const parts = plan.map(({ start, stop }, i) => {
        const part: Lifecycle = {};
        if (start !== "absent") {
          part.start = () => {
            log.push(`start ${i}`);
            if (start === "fail") {
              rollingBack = true;
              return Promise.reject(new Error(`start ${i}`));
            }
            if (start === "hang") {
              rollingBack = true;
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
            // 啟動失敗時的清理遇到卡住的 stop 是另一個測試。
            if (stop === "hang" && !rollingBack) {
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
        await expect(startAll(parts, starting.signal)).rejects.toThrow(`start ${broken}`);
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
      // 第二次 stop 什麼都不做。
      await running.stop(new AbortController().signal);
      assert.deepEqual(log, [...expectedStarts, ...expectedStops]);
    }),
    { numRuns: RUNS },
  );
  assert.ok(Math.min(seen.started, seen.failed) > RUNS / 10);
}, 60_000);

// 已知問題：清理時用的是不會中止的 signal，卡住的 stop 讓 startAll 永遠不返回。
test.failing("啟動失敗時，卡住的 stop 不會讓 startAll 一直等下去", async () => {
  const parts: Lifecycle[] = [
    { stop: () => new Promise(() => {}) },
    { start: () => Promise.reject(new Error("boom")) },
  ];
  const result = await Promise.race([
    startAll(parts, AbortSignal.timeout(100)).then(
      () => "started",
      () => "rejected",
    ),
    new Promise((resolve) => setTimeout(resolve, 500, "still waiting")),
  ]);
  expect(result).toBe("rejected");
});
