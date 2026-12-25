import { fileURLToPath } from "node:url";

// Runs the app's code in another process, isolated from the modules and state of the CLI.
const script = (extension: string) =>
  fileURLToPath(new URL(`./write-openapi${extension}`, import.meta.url));
// Tests run the source directly. The published package has compiled .js files.
const writer = script(import.meta.url.endsWith(".ts") ? ".ts" : ".js");

/**
 * Generates the OpenAPI document. With `check`, it writes nothing and returns 1 if the file is out
 * of date.
 */
export async function generate(entry: string, { check = false } = {}): Promise<number> {
  if (!(await Bun.file(entry).exists())) {
    console.error(`Can't find ${entry}`);
    return 1;
  }
  const child = Bun.spawn([process.execPath, writer, entry, check ? "check" : "write"], {
    stdio: ["inherit", "inherit", "inherit"],
  });
  return await child.exited;
}

/** Generates the document again when the entry or a file it imports changes. */
export function watch(entry: string): Bun.Subprocess {
  return Bun.spawn([process.execPath, "--watch", "--no-clear-screen", writer, entry, "watch"], {
    stdio: ["ignore", "inherit", "inherit"],
  });
}
