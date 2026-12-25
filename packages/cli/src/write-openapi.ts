// 由 openapi.ts 以獨立的程序執行：write-openapi <entry> <write | check | watch>
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [entry = "", mode] = process.argv.slice(2);

async function write(): Promise<number> {
  const module = (await import(pathToFileURL(resolve(entry)).href)) as { default?: unknown };
  const document = module.default;
  if (typeof document !== "object" || document === null) {
    console.error(`${entry} 要用 export default 匯出文件`);
    return 1;
  }
  const output = `${entry.replace(/\.[^./\\]+$/, "")}.json`;
  const text = `${JSON.stringify(document, null, 2)}\n`;
  const file = Bun.file(output);
  // 內容相同就不寫，dev 才不會多重啟一次。
  if ((await file.exists()) && (await file.text()) === text) return 0;
  if (mode === "check") {
    console.error(`${output} 不是最新的，執行 soyts openapi ${entry} 更新`);
    return 1;
  }
  await Bun.write(output, text);
  console.log(`已更新 ${output}`);
  return 0;
}

const code = await write().catch((error) => {
  console.error("產生 OpenAPI 文件失敗", error);
  return 1;
});
// app 可能留下計時器，所以明確結束。監看時要留著，等檔案變動。
if (mode !== "watch") process.exit(code);
