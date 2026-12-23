/**
 * 型別檢查後執行 entry，檔案變動就重啟。監看、檢查和重啟都由 Bun 處理，
 * 重啟前舊程序會收到 SIGTERM。
 */
export async function dev(entry: string): Promise<number> {
  if (!(await Bun.file(entry).exists())) {
    console.error(`找不到 ${entry}`);
    return 1;
  }
  const child = Bun.spawn([process.execPath, "--watch", "--check", "--no-clear-screen", entry], {
    stdio: ["inherit", "inherit", "inherit"],
  });

  // 終端機的 Ctrl+C 會直接送到子程序，這裡只要不先結束。
  // 再轉送一次的話，子程序會當成第二次訊號而強制結束。
  const wait = () => {};
  // Windows 的 kill 是強制結束，會跳過平順關閉，所以不轉送。
  const forward = () => {
    if (process.platform !== "win32") child.kill("SIGTERM");
  };
  process.on("SIGINT", wait);
  process.on("SIGTERM", forward);
  try {
    return await child.exited;
  } finally {
    process.off("SIGINT", wait);
    process.off("SIGTERM", forward);
  }
}
