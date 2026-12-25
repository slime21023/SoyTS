// Started by openapi.ts as a separate process: write-openapi <entry> <write | check | watch>
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [entry = "", mode] = process.argv.slice(2);

async function write(): Promise<number> {
  const module = (await import(pathToFileURL(resolve(entry)).href)) as { default?: unknown };
  const document = module.default;
  if (typeof document !== "object" || document === null) {
    console.error(`${entry} must export the document with export default`);
    return 1;
  }
  const output = `${entry.replace(/\.[^./\\]+$/, "")}.json`;
  const text = `${JSON.stringify(document, null, 2)}\n`;
  const file = Bun.file(output);
  // Don't write the same content again, or dev would restart once more.
  if ((await file.exists()) && (await file.text()) === text) return 0;
  if (mode === "check") {
    console.error(`${output} is out of date. Run soyts openapi ${entry} to update it`);
    return 1;
  }
  await Bun.write(output, text);
  console.log(`Updated ${output}`);
  return 0;
}

const code = await write().catch((error) => {
  console.error("Failed to generate the OpenAPI document", error);
  return 1;
});
// The app might leave timers behind, so exit explicitly. When watching, stay alive for changes.
if (mode !== "watch") process.exit(code);
