import { expect, test } from "bun:test";
import { createServer } from "../src/index.ts";

const app = { fetch: () => new Response("ok") };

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

test("port 被占用時 start 失敗", async () => {
  const first = createServer(app, { port: 0 });
  await first.start();
  const second = createServer(app, { port: Number(first.url.port) });
  try {
    await expect(second.start()).rejects.toThrow();
  } finally {
    await second.stop();
    await first.stop();
  }
});

test("啟動前讀 url 會丟出錯誤，重複 stop 不會", async () => {
  const server = createServer(app, { port: 0 });
  expect(() => server.url).toThrow("尚未啟動");
  await server.start();
  await server.stop();
  await server.stop();
});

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

// 請求處理完之後連線會變成閒置，不能等 keep-alive 逾時才結束。
test("有請求處理中時，stop 在請求完成後就結束", async () => {
  const gate = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const server = createServer(
    {
      fetch: async () => {
        started.resolve();
        await gate.promise;
        return new Response("done");
      },
    },
    { port: 0 },
  );
  await server.start();
  const pending = fetch(server.url).then((response) => response.text());
  await started.promise;

  const begin = performance.now();
  const stopping = server.stop(AbortSignal.timeout(10_000));
  setTimeout(() => gate.resolve(), 100);
  await stopping;
  expect(performance.now() - begin).toBeLessThan(1000);
  expect(await pending).toBe("done");
});

test("delayMs 過了才呼叫 stop", async () => {
  const result = await run(
    `${prelude} const begin = Date.now(); onShutdownSignal(async () => console.log(Date.now() - begin >= 290), { delayMs: 300 }); process.emit("SIGTERM");`,
  );
  expect(result.code).toEqual(0);
  expect(result.output.trim()).toEqual("true");
});
