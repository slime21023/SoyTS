// 檢查 packages 之間的相依方向，規則說明見 docs/packages.md。
const allowed: Record<string, string[]> = {
  "@soyts/core": [],
  "@soyts/adapter-bun": ["@soyts/core"],
  "@soyts/adapter-node": ["@soyts/core"],
  "@soyts/cli": [],
  "@soyts/conformance": ["@soyts/core"],
};

// core 要能在任何 WinterTC 環境執行，外部相依逐一審過才加入。
const coreExternal = ["croner", "rou3"];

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

if (violations.length > 0) {
  console.error(violations.join("\n"));
  process.exit(1);
}
