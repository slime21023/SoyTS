import { generate, watch } from "./openapi.ts";

/**
 * 型別檢查後執行 entry，檔案變動就重啟。監看、檢查和重啟都由 Bun 處理，
 * 重啟前舊程序會收到 SIGTERM。
 *
 * openapi 是產生文件的 entry。文件有變動才會寫檔，app 匯入了它就跟著重啟。
 */
export async function dev(entry: string, openapi?: string): Promise<number> {
  for (const path of openapi === undefined ? [entry] : [entry, openapi]) {
    if (await Bun.file(path).exists()) continue;
    console.error(`找不到 ${path}`);
    return 1;
  }
  // 第一次執行時還沒有文件，app 會匯入失敗，所以先產生。失敗時照常啟動，等使用者修正。
  if (openapi !== undefined) await generate(openapi);
  const generator = openapi === undefined ? undefined : watch(openapi);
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
    generator?.kill();
    process.off("SIGINT", wait);
    process.off("SIGTERM", forward);
  }
}
