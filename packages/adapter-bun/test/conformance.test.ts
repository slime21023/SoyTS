import { test } from "bun:test";
import { cases } from "@soyts/conformance";
import { createServer } from "../src/index.ts";

for (const { name, run, timeoutMs } of cases) test(name, () => run(createServer), timeoutMs);
