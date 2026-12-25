import { expect, test } from "bun:test";
import { parseCommand } from "../src/index.ts";

test("parses build and dev", () => {
  expect(parseCommand(["build", "src/main.ts", "--outfile", "out/app"])).toEqual({
    name: "build",
    entry: "src/main.ts",
    outfile: "out/app",
  });
  expect(parseCommand(["build", "src/main.ts"])).toMatchObject({ outfile: "dist/app" });
  expect(parseCommand(["dev", "src/main.ts"])).toEqual({ name: "dev", entry: "src/main.ts" });
});

test("parses openapi", () => {
  const openapi = "src/openapi.ts";
  expect(parseCommand(["dev", "a.ts", "--openapi", openapi])).toMatchObject({ openapi });
  expect(parseCommand(["build", "a.ts", "--openapi", openapi])).toMatchObject({ openapi });
  expect(parseCommand(["openapi", openapi])).toEqual({
    name: "openapi",
    entry: openapi,
    check: false,
  });
  expect(parseCommand(["openapi", openapi, "--check"])).toMatchObject({ check: true });
});

test("parses help and version", () => {
  expect(parseCommand(["--help"])).toEqual({ name: "help" });
  expect(parseCommand(["-v"])).toEqual({ name: "version" });
});

test.each([
  [[]],
  [["build"]],
  [["serve", "src/main.ts"]],
  [["dev", "a.ts", "b.ts"]],
  [["dev", "a.ts", "--outfile", "x"]],
  [["build", "a.ts", "--target", "bun-linux-x64"]],
  [["build", "a.ts", "--outfile"]],
  [["build", "a.ts", "--check"]],
  [["openapi", "a.ts", "--outfile", "x"]],
  [["openapi", "a.ts", "--openapi", "b.ts"]],
])("%p is rejected", (argv) => {
  expect(parseCommand(argv)).toBeUndefined();
});
