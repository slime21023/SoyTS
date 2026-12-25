import { generate, watch } from "./openapi.ts";

/**
 * Checks types, runs the entry, and restarts it when a file changes. Bun does the watching,
 * checking, and restarting. It sends SIGTERM to the old process first.
 *
 * `openapi` is the entry that generates the document. The file is written only if the document
 * changes, and the app restarts because it imports the file.
 */
export async function dev(entry: string, openapi?: string): Promise<number> {
  for (const path of openapi === undefined ? [entry] : [entry, openapi]) {
    if (await Bun.file(path).exists()) continue;
    console.error(`Can't find ${path}`);
    return 1;
  }
  // Without a document, the app's import would fail on the first run, so generate it first. If that
  // fails, start anyway and wait for a fix.
  if (openapi !== undefined) await generate(openapi);
  const generator = openapi === undefined ? undefined : watch(openapi);
  const child = Bun.spawn([process.execPath, "--watch", "--check", "--no-clear-screen", entry], {
    stdio: ["inherit", "inherit", "inherit"],
  });

  // Ctrl+C in a terminal goes straight to the child process, so this process only has to stay
  // alive. If it forwarded the signal, the child would see a second one and exit at once.
  const wait = () => {};
  // On Windows, kill() ends the process at once and skips the clean shutdown, so don't forward it.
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
