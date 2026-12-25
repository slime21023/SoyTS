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

test("依序啟動，反向關閉", async () => {
  const calls: string[] = [];
  const running = await startAll([part("db", calls), part("jobs", calls)], signal);
  await running.stop(signal);
  expect(calls).toEqual(["start:db", "start:jobs", "stop:jobs", "stop:db"]);
});

test("啟動失敗時關閉已啟動的元件", async () => {
  const calls: string[] = [];
  const broken: Lifecycle = {
    start: async () => {
      throw new Error("boom");
    },
  };
  await expect(startAll([part("db", calls), broken], signal)).rejects.toThrow("boom");
  expect(calls).toEqual(["start:db", "stop:db"]);
});

test("元件關閉逾時不會擋住其他元件", async () => {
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

test("啟動逾時後才完成的元件也會關閉", async () => {
  const calls: string[] = [];
  const late = slow("late", calls);
  const starting = new AbortController();
  const result = startAll([part("db", calls), late.part], starting.signal);
  setTimeout(() => starting.abort(new Error("逾時")), 5);
  setTimeout(late.finish, 20);
  await expect(result).rejects.toThrow("逾時");
  expect(calls).toEqual(["start:db", "stop:db", "start:late", "stop:late"]);
});

test("啟動期間呼叫 stop 會中止啟動並清理，不再啟動後面的元件", async () => {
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
  await expect(result).rejects.toThrow("啟動期間收到關閉要求");
  await stopping;
  expect(calls.toSorted()).toEqual(["start:db", "start:late", "stop:db", "stop:late"]);
});

test("啟動期間的 stop 遵守自己的期限，並回報清理失敗", async () => {
  const calls: string[] = [];
  let stopping: Promise<unknown> | undefined;
  const stuck: Lifecycle = { start: () => new Promise(() => {}) };
  const result = startAll([part("db", calls), stuck], signal, {
    onShutdown: (stop) =>
      void setTimeout(() => {
        stopping = stop(AbortSignal.timeout(20)).catch((error) => error);
      }, 5),
  });
  await expect(result).rejects.toThrow("啟動期間收到關閉要求");
  expect(await stopping).toBeInstanceOf(Error);
  expect(calls).toEqual(["start:db", "stop:db"]);
});

test("啟動完成後，onShutdown 拿到的 stop 和回傳的一樣", async () => {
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
