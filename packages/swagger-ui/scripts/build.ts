// Embeds the files of Swagger UI in dist/index.js as strings, so that every runtime can import it.
import { cp } from "node:fs/promises";

await Bun.build({ entrypoints: ["src/index.ts"], outdir: "dist", target: "browser" });

// The embedded code is under Apache-2.0, so the package has to include its license.
const source = "node_modules/swagger-ui-dist";
await cp(`${source}/LICENSE`, "dist/swagger-ui.LICENSE.txt");
await cp(`${source}/NOTICE`, "dist/swagger-ui.NOTICE.txt");
await cp(`${source}/swagger-ui-bundle.js.LICENSE.txt`, "dist/swagger-ui-bundle.js.LICENSE.txt");
