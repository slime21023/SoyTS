import { rm } from "node:fs/promises";
import { parseArgs } from "node:util";
import { dev } from "./dev.ts";

const usage = `用法：
  soyts build <entry> [--outfile <path>]   編成 AOT 執行檔，預設輸出 dist/app
  soyts dev <entry>                        型別檢查後執行，存檔就重啟
  soyts --help
  soyts --version`;

// Bun 只給警告，但執行檔會少掉要動態載入的程式碼，所以視為錯誤。
// TS100064：import() 或 require() 的路徑不是常數。
// TS100082：建置期無法判斷 new Worker() 從哪個檔案啟動。
const fatalWarnings = ["TS100064", "TS100082"];

export interface BuildCommand {
  name: "build";
  entry: string;
  outfile: string;
}

export type Command =
  BuildCommand | { name: "dev"; entry: string } | { name: "help" } | { name: "version" };

/** 解析命令列參數。指令格式不對時回傳 undefined。 */
export function parseCommand(argv: string[]): Command | undefined {
  let parsed: ReturnType<typeof readArgs>;
  try {
    parsed = readArgs(argv);
  } catch {
    // 不認識的選項，或選項缺少值。
    return undefined;
  }
  const { values, positionals } = parsed;
  if (values.help) return { name: "help" };
  if (values.version) return { name: "version" };

  const [name, entry, ...rest] = positionals;
  if (entry === undefined || rest.length > 0) return undefined;
  if (name === "build") return { name, entry, outfile: values.outfile ?? "dist/app" };
  if (name === "dev" && values.outfile === undefined) return { name, entry };
  return undefined;
}

function readArgs(argv: string[]) {
  return parseArgs({
    args: argv,
    options: {
      outfile: { type: "string" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
    },
    allowPositionals: true,
  });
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
  const command = parseCommand(argv);
  switch (command?.name) {
    case "build":
      return await build(command);
    case "dev":
      return await dev(command.entry);
    case "help":
      console.log(usage);
      return 0;
    case "version": {
      const manifest = await Bun.file(new URL("../package.json", import.meta.url)).json();
      console.log((manifest as { version: string }).version);
      return 0;
    }
    default:
      console.error(usage);
      return 1;
  }
}
