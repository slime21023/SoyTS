import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { main } from "../src/index.ts";

// Inside the package, so that @types/bun resolves, but outside test/, so that type checks skip it.
const root = join(import.meta.dir, "..", ".dev-test");
let directory: string;

beforeAll(async () => {
  await mkdir(root, { recursive: true });
  directory = await mkdtemp(join(root, "app-"));
  await Bun.write(join(directory, "package.json"), '{ "type": "module" }');
  await Bun.write(
    join(directory, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "esnext",
        module: "nodenext",
        strict: true,
        types: ["bun"],
        noEmit: true,
        allowImportingTsExtensions: true,
      },
      files: ["main.ts"],
    }),
  );
  await setMessage('"v1"');
  await Bun.write(
    join(directory, "main.ts"),
    `import { message } from "./message.ts";
const server = Bun.serve({
  port: 0,
  fetch: (request) => {
    if (new URL(request.url).pathname === "/exit") setTimeout(() => process.exit(0), 50);
    return new Response(message);
  },
});
process.on("SIGTERM", () => {
  console.log("closing", message);
  process.exit(0);
});
// Don't leave a process behind if a test fails halfway.
setTimeout(() => process.exit(1), 60_000).unref();
console.log("up", server.url.href);
`,
  );
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

function setMessage(expression: string) {
  return Bun.write(
    join(directory, "message.ts"),
    `export const message: string = ${expression};\n`,
  );
}

/** Runs soyts dev and collects its output. */
function start(args: string[]) {
  const runner = `import { main } from ${JSON.stringify(join(import.meta.dir, "..", "src", "index.ts"))};
process.exit(await main(${JSON.stringify(["dev", ...args])}));`;
  const child = Bun.spawn([process.execPath, "-e", runner], {
    cwd: directory,
    stdout: "pipe",
    stderr: "pipe",
  });
  const log = { text: "" };
  const collect = async (stream: ReadableStream<Uint8Array>) => {
    for await (const chunk of stream) log.text += new TextDecoder().decode(chunk);
  };
  void collect(child.stdout);
  void collect(child.stderr);

  const waitFor = async (pattern: RegExp, from: number) => {
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      const found = log.text.slice(from).match(pattern);
      if (found) return found;
      await Bun.sleep(50);
    }
    throw new Error(`Timed out waiting for ${pattern}. Output:\n${log.text}`);
  };
  const started = async (from: number) => (await waitFor(/up (\S+)/, from))[1] as string;
  return { child, log, waitFor, started };
}

test("restarts on save, doesn't run with a type error, and recovers after a fix", async () => {
  const { child, log, waitFor, started } = start(["main.ts"]);
  try {
    let url = await started(0);
    expect(await (await fetch(url)).text()).toBe("v1");

    let mark = log.text.length;
    await setMessage('"v2"');
    url = await started(mark);
    expect(log.text.slice(mark)).toContain("closing v1");
    expect(await (await fetch(url)).text()).toBe("v2");

    mark = log.text.length;
    await setMessage("3");
    await waitFor(/TS2322/, mark);
    await expect(fetch(url)).rejects.toThrow();

    mark = log.text.length;
    await setMessage('"v3"');
    url = await started(mark);
    expect(await (await fetch(`${url}exit`)).text()).toBe("v3");
    expect(await child.exited).toBe(0);
  } finally {
    child.kill();
  }
}, 90_000);

test("--openapi generates the document first, updates it with the source, and recovers after a fix", async () => {
  await setMessage('"v1"');
  await Bun.write(
    join(directory, "api.ts"),
    `import { message } from "./message.ts";
if (message === "bad") throw new Error("can't express");
export default { title: message };
`,
  );
  await Bun.write(
    join(directory, "documented.ts"),
    `import document from "./api.json" with { type: "json" };
const server = Bun.serve({
  port: 0,
  fetch: (request) => {
    if (new URL(request.url).pathname === "/exit") setTimeout(() => process.exit(0), 50);
    return Response.json(document);
  },
});
setTimeout(() => process.exit(1), 60_000).unref();
console.log("up", server.url.href);
`,
  );
  const { child, log, waitFor, started } = start(["documented.ts", "--openapi", "api.ts"]);
  try {
    let url = await started(0);
    expect(await (await fetch(url)).json()).toEqual({ title: "v1" });

    let mark = log.text.length;
    await setMessage('"bad"');
    await waitFor(/can't express/, mark);

    // --check also watches the files in tsconfig, so the service might restart once with the old
    // document. Wait for the restart after the update.
    mark = log.text.length;
    await setMessage('"v2"');
    const updated = await waitFor(/Updated api\.json[\s\S]*?up (\S+)/, mark);
    url = updated[1] as string;
    expect(await (await fetch(url)).json()).toEqual({ title: "v2" });

    await fetch(`${url}exit`);
    expect(await child.exited).toBe(0);
  } finally {
    child.kill();
  }
}, 90_000);

test("exits at once if the entry doesn't exist", async () => {
  const missing = join(directory, "missing.ts");
  expect(await main(["dev", missing])).toBe(1);
  expect(await main(["dev", join(directory, "main.ts"), "--openapi", missing])).toBe(1);
});
