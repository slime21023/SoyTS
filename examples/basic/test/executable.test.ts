import { expect, test } from "bun:test";
import { join } from "node:path";
import { echo } from "./echo.ts";

const executable = join(
  import.meta.dir,
  "..",
  "dist",
  process.platform === "win32" ? "basic.exe" : "basic",
);

test("編譯出的執行檔可以回應請求", async () => {
  const child = Bun.spawn([executable], { env: { ...process.env, PORT: "0" }, stdout: "pipe" });
  try {
    const { value } = await child.stdout.getReader().read();
    const { url } = JSON.parse(new TextDecoder().decode(value)) as { url: string };
    const response = await fetch(url);
    expect(await response.text()).toBe("hello from SoyTS");
    const greeting = await fetch(new URL("/hello/soy", url));
    expect(await greeting.text()).toBe("hello, soy (1)");
    expect(greeting.headers.get("x-request-id")).toBeTruthy();
    expect(await echo(url, "hi")).toBe("hi");
  } finally {
    child.kill();
    await child.exited;
  }
});

test("設定錯誤時啟動失敗，輸出欄位名稱但不含內容", async () => {
  const child = Bun.spawn([executable], {
    env: { ...process.env, PORT: "s3cret-value" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const output =
    (await new Response(child.stdout).text()) + (await new Response(child.stderr).text());
  expect(await child.exited).not.toBe(0);
  expect(output).toContain("PORT");
  expect(output).not.toContain("s3cret-value");
});

// Windows 無法從外部送這些訊號給子程序。
test.skipIf(process.platform === "win32").each(["SIGINT", "SIGTERM"] as const)(
  "收到 %s 後正常關閉",
  async (signal) => {
    const child = Bun.spawn([executable], { env: { ...process.env, PORT: "0" }, stdout: "pipe" });
    // 印出第一行代表服務已啟動，此時訊號處理要已經註冊好。
    await child.stdout.getReader().read();
    child.kill(signal);
    // 沒有處理訊號時程序會被直接終止，代碼不會是 0。
    expect(await child.exited).toBe(0);
  },
);
