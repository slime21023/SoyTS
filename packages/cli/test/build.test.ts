import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/index.ts";

let directory: string;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "soyts-cli-"));
});

afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
});

async function build(name: string, source: string) {
  const entry = join(directory, `${name}.ts`);
  await Bun.write(entry, source);
  const code = await main(["build", entry, "--outfile", join(directory, "out", name)]);
  const outputs = await readdir(join(directory, "out")).catch(() => []);
  return { code, built: outputs.some((file) => file.startsWith(name)) };
}

test("builds a program whose paths are constant", async () => {
  expect(await build("fixed", "console.log(1);\n")).toEqual({ code: 0, built: true });
}, 60_000);

test.each([
  ["dynamic-import", "await import(process.env.PLUGIN ?? '');\n"],
  ["dynamic-require", "declare const require: any;\nrequire(process.env.PLUGIN ?? '');\n"],
  ["dynamic-worker", "new Worker(process.env.PLUGIN ?? '');\n"],
])(
  "%s is an error and leaves no executable",
  async (name, source) => {
    expect(await build(name, source)).toEqual({ code: 1, built: false });
  },
  60_000,
);
