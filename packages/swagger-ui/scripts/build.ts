// 把 Swagger UI 的檔案以字串編進 dist/index.js，各種運行時都能直接匯入。
import { cp } from "node:fs/promises";

await Bun.build({ entrypoints: ["src/index.ts"], outdir: "dist", target: "browser" });

// 內嵌的程式碼是 Apache-2.0，發佈時要附上授權聲明。
const source = "node_modules/swagger-ui-dist";
await cp(`${source}/LICENSE`, "dist/swagger-ui.LICENSE.txt");
await cp(`${source}/NOTICE`, "dist/swagger-ui.NOTICE.txt");
await cp(`${source}/swagger-ui-bundle.js.LICENSE.txt`, "dist/swagger-ui-bundle.js.LICENSE.txt");
