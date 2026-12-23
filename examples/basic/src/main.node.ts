// Node.js 的進入點：node src/main.node.ts
import * as adapter from "@soyts/adapter-node";
import { start } from "./start.ts";

await start(adapter);
