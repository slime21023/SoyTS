import { test } from "node:test";
import { cases } from "@soyts/conformance";
import { createServer } from "../src/index.ts";

for (const { name, run } of cases) test(name, () => run(createServer));
