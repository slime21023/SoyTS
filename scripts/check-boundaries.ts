// 檢查 packages 之間的相依方向，規則說明見 docs/contributing/packages.md。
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

// core 要能在任何 WinterTC 環境執行，外部相依逐一審過才加入。
const coreExternal = ["croner"];

const violations: string[] = [];
for await (const path of new Bun.Glob("packages/*/package.json").scan(".")) {
  const manifest = await Bun.file(path).json();
  const rule = allowed[manifest.name];
  if (rule === undefined) {
    violations.push(`${manifest.name}：新套件要先在 scripts/check-boundaries.ts 登記`);
    continue;
  }
  const deps = { ...manifest.dependencies, ...manifest.peerDependencies };
  for (const dep of Object.keys(deps)) {
    if (dep.startsWith("@soyts/") && !rule.includes(dep)) {
      violations.push(`${manifest.name} 不可相依 ${dep}`);
    }
  }
  if (manifest.name === "@soyts/core") {
    for (const dep of Object.keys(deps).filter((name) => !coreExternal.includes(name))) {
      violations.push(`@soyts/core 不可相依 ${dep}`);
    }
  }
}

// router 和它的測試只能匯入自己目錄裡的檔案，之後要拆成套件時可以整個搬走。
const transpiler = new Bun.Transpiler({ loader: "ts" });
for (const root of ["packages/core/src/router", "packages/core/test/router"]) {
  for await (const file of new Bun.Glob("**/*.ts").scan(root)) {
    const path = `${root}/${file.replaceAll("\\", "/")}`;
    const source = await Bun.file(path).text();
    // scanImports 會略過只匯入型別的敘述，所以另外用字串比對。
    const imports = new Set([
      ...transpiler.scanImports(source).map((item) => item.path),
      ...[...source.matchAll(/\bfrom\s+["']([^"']+)["']/g)].map((match) => match[1] as string),
    ]);
    for (const specifier of imports) {
      if (!specifier.startsWith(".")) {
        // 測試可以用測試工具，原始碼不可有任何外部相依。
        if (root.includes("/src/")) violations.push(`${path} 不可相依 ${specifier}`);
        continue;
      }
      const target = new URL(specifier, `file:///${path}`).pathname.slice(1);
      const inside = ["packages/core/src/router/", "packages/core/test/router/"];
      const allowedRoots = root.includes("/src/") ? inside.slice(0, 1) : inside;
      if (!allowedRoots.some((dir) => target.startsWith(dir))) {
        violations.push(`${path} 不可匯入目錄外的 ${specifier}`);
      }
    }
  }
}

// core 的目錄由底層到上層。只能匯入自己或更底層的目錄，根目錄的進入點不受限制。
const layers = ["router", "request", "steps", "responses", "app", "service"];
const source = "packages/core/src";
for await (const file of new Bun.Glob("*/**/*.ts").scan(source)) {
  const path = file.replaceAll("\\", "/");
  const layer = layers.indexOf(path.split("/")[0] as string);
  if (layer === -1) {
    violations.push(`${source}/${path}：新目錄要先在 scripts/check-boundaries.ts 登記`);
    continue;
  }
  const text = await Bun.file(`${source}/${path}`).text();
  for (const [, specifier] of text.matchAll(/\bfrom\s+["'](\.[^"']+)["']/g)) {
    const target = new URL(specifier as string, `file:///${path}`).pathname.slice(1);
    // logger 是共用的 interface。
    if (target === "logger.ts" || layers.slice(0, layer + 1).includes(target.split("/")[0] ?? "")) {
      continue;
    }
    violations.push(`${source}/${path} 不可匯入上層的 ${target}`);
  }
}

if (violations.length > 0) {
  console.error(violations.join("\n"));
  process.exit(1);
}
