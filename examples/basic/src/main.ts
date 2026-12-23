// Bun 的進入點，可編成 AOT 執行檔。
import * as adapter from "@soyts/adapter-bun";
import { start } from "./start.ts";

await start(adapter);
