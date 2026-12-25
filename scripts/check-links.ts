// Checks links between Markdown files, including heading anchors, which VitePress doesn't check.
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

// Pages on the site link to files outside docs/ with their GitHub address.
const repository = "https://github.com/slime21023/SoyTS/";
const problems: string[] = [];

const withoutCode = (text: string) => text.replace(/^```[\s\S]*?^```/gm, "");

/** GitHub and VitePress agree on the anchors of headings made of plain words. */
const slug = (heading: string) =>
  heading
    .toLowerCase()
    .replace(/[^\w\- ]/g, "")
    .trim()
    .replaceAll(" ", "-");

async function anchors(path: string): Promise<Set<string>> {
  const text = withoutCode(await Bun.file(path).text());
  return new Set([...text.matchAll(/^#+ (.+)$/gm)].map(([, heading = ""]) => slug(heading)));
}

const files = new Bun.Glob("{*.md,{docs,packages,examples}/**/*.md}");
for await (const found of files.scan(".")) {
  const file = found.replaceAll("\\", "/");
  if (/(^|\/)(node_modules|dist)\//.test(file)) continue;
  const text = withoutCode(await Bun.file(file).text());
  for (const [, link = ""] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
    let target: string;
    let anchor: string | undefined;
    if (link.startsWith(repository)) {
      target = link.slice(repository.length).replace(/^(blob|tree)\/master\//, "");
    } else if (/^[a-z]+:/.test(link)) {
      continue;
    } else {
      const [path = "", hash] = link.split("#");
      target = path === "" ? file : join(dirname(file), path);
      anchor = hash;
    }
    if (!existsSync(target)) problems.push(`${file}: ${link} doesn't exist`);
    else if (anchor !== undefined && !(await anchors(target)).has(anchor)) {
      problems.push(`${file}: ${link} has no such heading`);
    }
  }
}

if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exit(1);
}
