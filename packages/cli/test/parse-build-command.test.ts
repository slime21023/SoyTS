import { expect, test } from "bun:test";
import { parseBuildCommand } from "../src/index.ts";

test("解析 entry 與 outfile", () => {
  expect(parseBuildCommand(["build", "src/main.ts", "--outfile", "out/app"])).toEqual({
    entry: "src/main.ts",
    outfile: "out/app",
  });
});

test("缺少 entry 或指令不明時不執行", () => {
  expect(parseBuildCommand(["build"])).toBeUndefined();
  expect(parseBuildCommand(["serve", "src/main.ts"])).toBeUndefined();
});
