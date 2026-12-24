import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { test } from "node:test";

// Windows 無法從外部送 SIGTERM 給子程序，所以在子程序裡自己觸發。
function run(script: string): Promise<{ code: number; output: string }> {
  return new Promise((resolve) => {
    const child = execFile(
      process.execPath,
      ["--input-type=module-typescript", "-e", script],
      { cwd: import.meta.dirname, timeout: 20_000 },
      (_error, output) => resolve({ code: child.exitCode ?? -1, output }),
    );
  });
}

const prelude = 'import { onShutdownSignal } from "../src/shutdown.ts";';

test("收到訊號後關閉，成功時代碼是 0", async () => {
  const result = await run(
    `${prelude} onShutdownSignal(async () => console.log("stopped")); process.emit("SIGTERM");`,
  );
  assert.deepEqual(result.code, 0);
  assert.deepEqual(result.output.trim(), "stopped");
});

test("stop 失敗或逾時，代碼是 1", async () => {
  for (const stop of [
    'async () => { throw new Error("boom"); }',
    "(signal) => new Promise((_, reject) => { signal.onabort = () => reject(signal.reason); })",
    // 忽略 signal 又永遠不結束：第二次訊號要能強制結束。
    "() => new Promise(() => {})",
  ]) {
    const again = stop.startsWith("()") ? 'process.emit("SIGINT");' : "";
    const result = await run(
      `${prelude} onShutdownSignal(${stop}, { timeoutMs: 50 }); process.emit("SIGINT"); ${again}`,
    );
    assert.deepEqual(result.code, 1);
  }
});

test("delayMs 過了才呼叫 stop", async () => {
  const result = await run(
    `${prelude} const begin = performance.now(); onShutdownSignal(async () => console.log(performance.now() - begin >= 250), { delayMs: 300 }); process.emit("SIGTERM");`,
  );
  assert.deepEqual(result.code, 0);
  assert.deepEqual(result.output.trim(), "true");
});

test("啟動期間收到訊號，已啟動的元件都會關閉", async () => {
  const result = await run(
    `${prelude} import { startAll } from "@soyts/core";
    const part = (name, ms) => ({
      start: () => new Promise((resolve) => setTimeout(resolve, ms)),
      stop: async () => console.log(name),
    });
    setTimeout(() => process.emit("SIGTERM"), 20);
    await startAll([part("db", 0), part("slow", 200)], new AbortController().signal, {
      onShutdown: (stop) => onShutdownSignal(stop),
    });
    console.log("不該啟動完成");`,
  );
  assert.deepEqual(result.code, 0);
  assert.deepEqual(result.output.trim().split(/\s+/), ["db", "slow"]);
});
