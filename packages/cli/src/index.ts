import { parseArgs } from "node:util";

const usage = "用法：soyts build <entry> [--outfile <path>]";

/** 組出傳給 bun 的參數。指令格式不對時回傳 undefined。 */
export function buildArgs(argv: string[]): string[] | undefined {
  const { values, positionals } = parseArgs({
    args: argv,
    options: { outfile: { type: "string", default: "dist/app" } },
    allowPositionals: true,
  });
  const [command, entry, ...rest] = positionals;
  if (command !== "build" || entry === undefined || rest.length > 0) return undefined;
  return ["build", "--compile", "--aot", entry, "--outfile", values.outfile];
}

export async function main(argv: string[]): Promise<number> {
  const args = buildArgs(argv);
  if (args === undefined) {
    console.error(usage);
    return 1;
  }
  const child = Bun.spawn([process.execPath, ...args], { stdout: "inherit", stderr: "inherit" });
  return await child.exited;
}
