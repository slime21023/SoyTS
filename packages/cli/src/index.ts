import { rm } from "node:fs/promises";
import { parseArgs } from "node:util";

const usage = "用法：soyts build <entry> [--outfile <path>]";

// Bun 只給警告，但執行檔會少掉要動態載入的程式碼，所以視為錯誤。
// TS100064：import() 或 require() 的路徑不是常數。
// TS100082：建置期無法判斷 new Worker() 從哪個檔案啟動。
const fatalWarnings = ["TS100064", "TS100082"];

export interface BuildCommand {
  entry: string;
  outfile: string;
}

/** 解析命令列參數。指令格式不對時回傳 undefined。 */
export function parseBuildCommand(argv: string[]): BuildCommand | undefined {
  const { values, positionals } = parseArgs({
    args: argv,
    options: { outfile: { type: "string", default: "dist/app" } },
    allowPositionals: true,
  });
  const [command, entry, ...rest] = positionals;
  if (command !== "build" || entry === undefined || rest.length > 0) return undefined;
  return { entry, outfile: values.outfile };
}

async function build({ entry, outfile }: BuildCommand): Promise<number> {
  const result = await Bun.build({
    entrypoints: [entry],
    compile: { outfile, aot: true },
    throw: false,
  });
  for (const log of result.logs) console.error(log);
  if (!result.success) return 1;

  const fatal = result.logs.some((log) =>
    fatalWarnings.some((code) => log.message.startsWith(`${code}:`)),
  );
  if (fatal) {
    // 有警告時 Bun 仍會寫出執行檔，刪掉以免被當成可用的產物。
    await Promise.all(result.outputs.map((output) => rm(output.path, { force: true })));
    console.error("建置失敗：執行檔不可在執行期動態載入程式碼");
    return 1;
  }
  for (const output of result.outputs) console.log(`已編譯 ${output.path}`);
  return 0;
}

export async function main(argv: string[]): Promise<number> {
  const command = parseBuildCommand(argv);
  if (command === undefined) {
    console.error(usage);
    return 1;
  }
  return await build(command);
}
