import { expect, test } from "bun:test";
import { startAll } from "../src/host.ts";
import type { Lifecycle } from "../src/index.ts";

const signal = new AbortController().signal;

function part(name: string, calls: string[]): Lifecycle {
  return {
    start: async () => void calls.push(`start:${name}`),
    stop: async () => void calls.push(`stop:${name}`),
  };
}

test("starts in order and stops in reverse", async () => {
  const calls: string[] = [];
  const running = await startAll([part("db", calls), part("jobs", calls)], signal);
  await running.stop(signal);
  expect(calls).toEqual(["start:db", "start:jobs", "stop:jobs", "stop:db"]);
});

test("a failed start stops the parts that have started", async () => {
  const calls: string[] = [];
  const broken: Lifecycle = {
    start: async () => {
      throw new Error("boom");
    },
  };
  await expect(startAll([part("db", calls), broken], signal)).rejects.toThrow("boom");
  expect(calls).toEqual(["start:db", "stop:db"]);
});

test("a part that takes too long to stop doesn't block the others", async () => {
  const calls: string[] = [];
  const stuck: Lifecycle = { stop: () => new Promise(() => {}) };
  const running = await startAll([part("db", calls), stuck], signal);
  await expect(running.stop(AbortSignal.timeout(10))).rejects.toBeInstanceOf(AggregateError);
  expect(calls).toContain("stop:db");
});

/** Ignores the signal. The test decides when it has started. */
function slow(name: string, calls: string[]) {
  const gate = Promise.withResolvers<void>();
  const slowPart: Lifecycle = {
    start: async () => {
      await gate.promise;
      calls.push(`start:${name}`);
    },
    stop: async () => void calls.push(`stop:${name}`),
  };
  return { part: slowPart, finish: gate.resolve };
}

test("a part that starts after the timeout is stopped too", async () => {
  const calls: string[] = [];
  const late = slow("late", calls);
  const starting = new AbortController();
  const result = startAll([part("db", calls), late.part], starting.signal);
  setTimeout(() => starting.abort(new Error("timed out")), 5);
  setTimeout(late.finish, 20);
  await expect(result).rejects.toThrow("timed out");
  expect(calls).toEqual(["start:db", "stop:db", "start:late", "stop:late"]);
});

test("stop during startup interrupts it, cleans up, and starts no more parts", async () => {
  const calls: string[] = [];
  const late = slow("late", calls);
  let stopping: Promise<void> | undefined;
  const result = startAll([part("db", calls), late.part, part("server", calls)], signal, {
    onShutdown: (stop) =>
      void setTimeout(() => {
        stopping = stop(signal);
        late.finish();
      }, 5),
  });
  await expect(result).rejects.toThrow("Shutdown was requested during startup");
  await stopping;
  expect(calls.toSorted()).toEqual(["start:db", "start:late", "stop:db", "stop:late"]);
});

test("stop during startup follows its own deadline and reports cleanup failures", async () => {
  const calls: string[] = [];
  let stopping: Promise<unknown> | undefined;
  const stuck: Lifecycle = { start: () => new Promise(() => {}) };
  const result = startAll([part("db", calls), stuck], signal, {
    onShutdown: (stop) =>
      void setTimeout(() => {
        stopping = stop(AbortSignal.timeout(20)).catch((error) => error);
      }, 5),
  });
  await expect(result).rejects.toThrow("Shutdown was requested during startup");
  expect(await stopping).toBeInstanceOf(Error);
  expect(calls).toEqual(["start:db", "stop:db"]);
});

test("after startup, the stop given to onShutdown works like the returned one", async () => {
  const calls: string[] = [];
  let stop: ((signal: AbortSignal) => Promise<void>) | undefined;
  const running = await startAll([part("db", calls)], signal, {
    onShutdown: (given) => {
      stop = given;
    },
  });
  await stop?.(signal);
  await running.stop(signal);
  expect(calls).toEqual(["start:db", "stop:db"]);
});
