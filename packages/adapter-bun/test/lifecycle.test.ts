import { expect, test } from "bun:test";

// Windows 無法從外部送 SIGTERM 給子程序，所以在子程序裡自己觸發。
async function run(script: string) {
  const child = Bun.spawn([process.execPath, "-e", script], {
    cwd: import.meta.dir,
    stdout: "pipe",
    stderr: "pipe",
  });
  const output = await new Response(child.stdout).text();
  return { code: await child.exited, output };
}

const prelude = 'import { onShutdownSignal } from "../src/shutdown.ts";';

test("收到訊號後關閉，成功時代碼是 0", async () => {
  const result = await run(
    `${prelude} onShutdownSignal(async () => console.log("stopped")); process.emit("SIGTERM");`,
  );
  expect(result.code).toEqual(0);
  expect(result.output.trim()).toEqual("stopped");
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
    expect(result.code).toEqual(1);
  }
});

test("delayMs 過了才呼叫 stop", async () => {
  const result = await run(
    `${prelude} const begin = performance.now(); onShutdownSignal(async () => console.log(performance.now() - begin >= 250), { delayMs: 300 }); process.emit("SIGTERM");`,
  );
  expect(result.code).toEqual(0);
  expect(result.output.trim()).toEqual("true");
});
