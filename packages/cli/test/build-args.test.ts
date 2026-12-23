import { expect, test } from "bun:test";
import { buildArgs } from "../src/index.ts";

test("build 指令轉成 AOT 編譯參數", () => {
  expect(buildArgs(["build", "src/main.ts", "--outfile", "out/app"])).toEqual([
    "build",
    "--compile",
    "--aot",
    "src/main.ts",
    "--outfile",
    "out/app",
  ]);
});

test("缺少 entry 或指令不明時不執行", () => {
  expect(buildArgs(["build"])).toBeUndefined();
  expect(buildArgs(["serve", "src/main.ts"])).toBeUndefined();
});
