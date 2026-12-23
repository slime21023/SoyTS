import { expect, test } from "bun:test";
import { parseCommand } from "../src/index.ts";

test("解析 build 與 dev", () => {
  expect(parseCommand(["build", "src/main.ts", "--outfile", "out/app"])).toEqual({
    name: "build",
    entry: "src/main.ts",
    outfile: "out/app",
  });
  expect(parseCommand(["build", "src/main.ts"])).toMatchObject({ outfile: "dist/app" });
  expect(parseCommand(["dev", "src/main.ts"])).toEqual({ name: "dev", entry: "src/main.ts" });
});

test("解析 help 與 version", () => {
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
])("%p 不執行", (argv) => {
  expect(parseCommand(argv)).toBeUndefined();
});
