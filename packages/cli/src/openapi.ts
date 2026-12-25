import { fileURLToPath } from "node:url";

// 在另一個程序執行 app 的程式碼，不受 CLI 自己的模組與狀態影響。
const script = (extension: string) =>
  fileURLToPath(new URL(`./write-openapi${extension}`, import.meta.url));
// 測試直接執行原始碼，發佈後是編譯好的 .js。
const writer = script(import.meta.url.endsWith(".ts") ? ".ts" : ".js");

/** 產生 OpenAPI 文件。check 為 true 時不寫檔，文件過期就回傳 1。 */
export async function generate(entry: string, { check = false } = {}): Promise<number> {
  if (!(await Bun.file(entry).exists())) {
    console.error(`找不到 ${entry}`);
    return 1;
  }
  const child = Bun.spawn([process.execPath, writer, entry, check ? "check" : "write"], {
    stdio: ["inherit", "inherit", "inherit"],
  });
  return await child.exited;
}

/** entry 或它匯入的檔案變動時重新產生。 */
export function watch(entry: string): Bun.Subprocess {
  return Bun.spawn([process.execPath, "--watch", "--no-clear-screen", writer, entry, "watch"], {
    stdio: ["ignore", "inherit", "inherit"],
  });
}
