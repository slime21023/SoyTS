import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/index.ts";

let directory: string;
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "soyts-openapi-"));
});
afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
});

const at = (name: string) => join(directory, name);
const exporting = (title: string) =>
  // It has to exit even if a timer is left.
  `setInterval(() => {}, 1000);\nexport default { info: { title: "${title}" } };\n`;

test("writes a .json of the same name, skips identical content, and only compares with check", async () => {
  const entry = at("openapi.ts");
  await Bun.write(entry, exporting("v1"));
  expect(await main(["openapi", entry, "--check"])).toBe(1);
  expect(await Bun.file(at("openapi.json")).exists()).toBe(false);

  expect(await main(["openapi", entry])).toBe(0);
  expect(await Bun.file(at("openapi.json")).json()).toEqual({ info: { title: "v1" } });
  expect(await main(["openapi", entry, "--check"])).toBe(0);
  const { mtimeMs } = await stat(at("openapi.json"));
  expect(await main(["openapi", entry])).toBe(0);
  expect((await stat(at("openapi.json"))).mtimeMs).toBe(mtimeMs);

  await Bun.write(entry, exporting("v2"));
  expect(await main(["openapi", entry, "--check"])).toBe(1);
  expect(await Bun.file(at("openapi.json")).json()).toEqual({ info: { title: "v1" } });
}, 30_000);

test("build updates the document first and stops if that fails", async () => {
  await Bun.write(at("api.ts"), exporting("built"));
  await Bun.write(
    at("main.ts"),
    'import document from "./api.json" with { type: "json" };\nconsole.log(document.info.title);\n',
  );
  const outfile = at("app");
  const build = (openapi: string) =>
    main(["build", at("main.ts"), "--outfile", outfile, "--openapi", openapi]);

  await Bun.write(at("broken.ts"), 'throw new Error("x");\n');
  await Bun.write(at("empty.ts"), "export const a = 1;\n");
  for (const name of ["broken.ts", "empty.ts", "missing.ts"]) {
    expect(await build(at(name))).toBe(1);
  }
  expect(await Bun.file(outfile).exists()).toBe(false);

  expect(await build(at("api.ts"))).toBe(0);
  const file = process.platform === "win32" ? `${outfile}.exe` : outfile;
  expect(await Bun.$`${file}`.text()).toBe("built\n");
}, 60_000);
