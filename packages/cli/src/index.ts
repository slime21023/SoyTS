import { rm } from "node:fs/promises";
import { parseArgs } from "node:util";
import { dev } from "./dev.ts";
import { generate } from "./openapi.ts";

const usage = `Usage:
  soyts build <entry> [--outfile <path>] [--openapi <entry>]
      Build an AOT executable. The default output is dist/app
  soyts dev <entry> [--openapi <entry>]
      Check types, run the entry, and restart when a file changes
  soyts openapi <entry> [--check]
      Run the entry and write its default export to a .json file of the same name. With --check, only check that the file is up to date
  soyts --help
  soyts --version`;

// Bun only warns about these, but the executable would lack the code that's loaded dynamically, so
// they count as errors.
// TS100064: the path of an import() or require() isn't a constant.
// TS100082: the build can't tell which file a new Worker() starts from.
const fatalWarnings = ["TS100064", "TS100082"];

export interface BuildCommand {
  name: "build";
  entry: string;
  outfile: string;
  /** Entry that generates the OpenAPI document before the build. */
  openapi?: string;
}

export type Command =
  | BuildCommand
  | { name: "dev"; entry: string; openapi?: string }
  | { name: "openapi"; entry: string; check: boolean }
  | { name: "help" }
  | { name: "version" };

/** Parses the command line. Returns undefined if the command is invalid. */
export function parseCommand(argv: string[]): Command | undefined {
  let parsed: ReturnType<typeof readArgs>;
  try {
    parsed = readArgs(argv);
  } catch {
    // An unknown option, or an option without its value.
    return undefined;
  }
  const { values, positionals } = parsed;
  if (values.help) return { name: "help" };
  if (values.version) return { name: "version" };

  const [name, entry, ...rest] = positionals;
  if (entry === undefined || rest.length > 0) return undefined;
  const { outfile, openapi, check } = values;
  if (name === "openapi") {
    if (outfile !== undefined || openapi !== undefined) return undefined;
    return { name, entry, check: check ?? false };
  }
  if (check !== undefined) return undefined;
  const documented = openapi === undefined ? {} : { openapi };
  if (name === "build") return { name, entry, outfile: outfile ?? "dist/app", ...documented };
  if (name === "dev" && outfile === undefined) return { name, entry, ...documented };
  return undefined;
}

function readArgs(argv: string[]) {
  return parseArgs({
    args: argv,
    options: {
      outfile: { type: "string" },
      openapi: { type: "string" },
      check: { type: "boolean" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
    },
    allowPositionals: true,
  });
}

async function build({ entry, outfile, openapi }: BuildCommand): Promise<number> {
  if (openapi !== undefined) {
    const code = await generate(openapi);
    if (code !== 0) return code;
  }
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
    // Bun writes the executable even with warnings. Delete it so that nobody uses it.
    await Promise.all(result.outputs.map((output) => rm(output.path, { force: true })));
    console.error("Build failed: an executable can't load code dynamically at runtime");
    return 1;
  }
  for (const output of result.outputs) console.log(`Built ${output.path}`);
  return 0;
}

export async function main(argv: string[]): Promise<number> {
  const command = parseCommand(argv);
  switch (command?.name) {
    case "build":
      return await build(command);
    case "dev":
      return await dev(command.entry, command.openapi);
    case "openapi":
      return await generate(command.entry, { check: command.check });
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
