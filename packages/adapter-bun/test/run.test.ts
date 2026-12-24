import { expect, test } from "bun:test";

// Windows 無法從外部送 SIGTERM 給子程序，所以在子程序裡自己觸發。
async function execute(script: string) {
  const child = Bun.spawn([process.execPath, "-e", script], {
    cwd: import.meta.dir,
    stdout: "pipe",
    stderr: "ignore",
  });
  const output = await new Response(child.stdout).text();
  return { code: await child.exited, output };
}

const prelude = `
  import { run } from "../src/index.ts";
  const app = { fetch: async () => new Response("ok") };
  const db = { stop: async () => console.log("db 已關閉") };
`;

test("收到訊號後關閉元件，代碼是 0", async () => {
  const result = await execute(`${prelude}
  await run(() => ({ app, port: 0, hostname: "127.0.0.1", parts: [db] }));
  process.emit("SIGTERM");
  `);
  expect(result.code).toBe(0);
  expect(result.output).toContain("db 已關閉");
});

test("啟動逾時會關閉已啟動的元件，代碼是 1", async () => {
  const result = await execute(`${prelude}
  // 沒有任何連線或計時器，只有啟動期限讓程序存活。
  const stuck = { start: (signal) => new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason));
  }) };
  await run(() => ({ app, port: 0, parts: [db, stuck], startTimeoutMs: 50 }));
  `);
  expect(result.code).toBe(1);
  expect(result.output).toContain("db 已關閉");
});
