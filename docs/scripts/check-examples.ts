// Type-checks the complete examples in the documentation.
//
// A TypeScript block that starts with a comment naming a file, such as `// app.ts`, is a complete
// file. The files on one page are checked together. Other blocks are fragments and aren't checked.
import { rm } from "node:fs/promises";

const output = ".examples";
await rm(output, { recursive: true, force: true });

const pages = ["../README.md", ...new Bun.Glob("**/*.md").scanSync(".")].filter(
  (page) => !page.includes("node_modules"),
);
let count = 0;
for (const page of pages) {
  const text = await Bun.file(page).text();
  const folder = page.replace("../", "").replace(/\.md$/, "").replaceAll("\\", "/");
  const seen = new Set<string>();
  for (const [, code = ""] of text.matchAll(/^```ts\n([\s\S]*?)^```/gm)) {
    const name = code.match(/^\/\/ ([\w./-]+\.ts)\n/)?.[1];
    if (name === undefined) continue;
    if (seen.has(name)) throw new Error(`${page} has two files called ${name}`);
    seen.add(name);
    await Bun.write(`${output}/${folder}/${name}`, code);
    count++;
  }
}

await Bun.write(
  `${output}/tsconfig.json`,
  JSON.stringify({
    extends: "../../tsconfig.base.json",
    compilerOptions: { noEmit: true, types: ["bun"], resolveJsonModule: true },
    include: ["**/*.ts"],
  }),
);
const check = Bun.spawn(["tsc", "-p", output], { stdio: ["ignore", "inherit", "inherit"] });
if ((await check.exited) !== 0) process.exit(1);
console.log(`Checked ${count} examples`);
