import { expect, test } from "bun:test";
import { type Lifecycle, startAll } from "../src/index.ts";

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
