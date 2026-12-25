// Checks the dependencies between packages. The rules are in docs/contributing/packages.md.
const allowed: Record<string, string[]> = {
  "@soyts/core": [],
  "@soyts/adapter-bun": ["@soyts/core"],
  "@soyts/adapter-node": ["@soyts/core"],
  "@soyts/adapter-workers": ["@soyts/core"],
  "@soyts/otel": ["@soyts/core"],
  "@soyts/swagger-ui": [],
  "@soyts/cli": [],
  "@soyts/conformance": ["@soyts/core"],
};

// core has to run in any WinterTC environment, so each external dependency is reviewed before it's
// added.
const coreExternal = ["croner"];

const violations: string[] = [];
for await (const path of new Bun.Glob("packages/*/package.json").scan(".")) {
  const manifest = await Bun.file(path).json();
  const rule = allowed[manifest.name];
  if (rule === undefined) {
    violations.push(`${manifest.name}: register the new package in scripts/check-boundaries.ts`);
    continue;
  }
  const deps = { ...manifest.dependencies, ...manifest.peerDependencies };
  for (const dep of Object.keys(deps)) {
    if (dep.startsWith("@soyts/") && !rule.includes(dep)) {
      violations.push(`${manifest.name} can't depend on ${dep}`);
    }
  }
  if (manifest.name === "@soyts/core") {
    for (const dep of Object.keys(deps).filter((name) => !coreExternal.includes(name))) {
      violations.push(`@soyts/core can't depend on ${dep}`);
    }
  }
}

// The router and its tests can import only from their own directories, so that they can become a
// package later.
const transpiler = new Bun.Transpiler({ loader: "ts" });
for (const root of ["packages/core/src/router", "packages/core/test/router"]) {
  for await (const file of new Bun.Glob("**/*.ts").scan(root)) {
    const path = `${root}/${file.replaceAll("\\", "/")}`;
    const source = await Bun.file(path).text();
    // scanImports skips imports that contain only types, so also search the text.
    const imports = new Set([
      ...transpiler.scanImports(source).map((item) => item.path),
      ...[...source.matchAll(/\bfrom\s+["']([^"']+)["']/g)].map((match) => match[1] as string),
    ]);
    for (const specifier of imports) {
      if (!specifier.startsWith(".")) {
        // Tests can use test tools. The source can't have any external dependency.
        if (root.includes("/src/")) violations.push(`${path} can't depend on ${specifier}`);
        continue;
      }
      const target = new URL(specifier, `file:///${path}`).pathname.slice(1);
      const inside = ["packages/core/src/router/", "packages/core/test/router/"];
      const allowedRoots = root.includes("/src/") ? inside.slice(0, 1) : inside;
      if (!allowedRoots.some((dir) => target.startsWith(dir))) {
        violations.push(`${path} can't import ${specifier} from outside its directory`);
      }
    }
  }
}

// The directories of core, from the lowest layer up. Each can import only from itself and lower
// ones. The entry points in the root aren't restricted.
const layers = ["router", "request", "steps", "responses", "app", "service"];
const source = "packages/core/src";
for await (const file of new Bun.Glob("*/**/*.ts").scan(source)) {
  const path = file.replaceAll("\\", "/");
  const layer = layers.indexOf(path.split("/")[0] as string);
  if (layer === -1) {
    violations.push(`${source}/${path}: register the new directory in scripts/check-boundaries.ts`);
    continue;
  }
  const text = await Bun.file(`${source}/${path}`).text();
  for (const [, specifier] of text.matchAll(/\bfrom\s+["'](\.[^"']+)["']/g)) {
    const target = new URL(specifier as string, `file:///${path}`).pathname.slice(1);
    // `logger` is a shared interface.
    if (target === "logger.ts" || layers.slice(0, layer + 1).includes(target.split("/")[0] ?? "")) {
      continue;
    }
    violations.push(`${source}/${path} can't import ${target} from a higher layer`);
  }
}

if (violations.length > 0) {
  console.error(violations.join("\n"));
  process.exit(1);
}
