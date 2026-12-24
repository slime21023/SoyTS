import { test } from "bun:test";
import assert from "node:assert/strict";
import * as fc from "fast-check";
import { canonicalPath, pathOf } from "../../src/router/path.ts";
import { canonOracle } from "./oracle/oracle.ts";

const RUNS = Number(process.env.RUNS ?? 1500);

const hex = fc.nat(255).map((n) => n.toString(16).padStart(2, "0"));
const escaped = hex.chain((h) => fc.constantFrom(`%${h}`, `%${h.toUpperCase()}`));
const piece = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.constantFrom("a", "Z", "9", ".", "..", "/", "/", "@", "*", "[", "^", "-"),
  },
  { weight: 3, arbitrary: escaped },
  {
    weight: 1,
    arbitrary: fc.constantFrom("%2e", "%2E", "%2f", "%5c", "%25", "%61", "%E4%BD%A0", "%e4%bd%a0"),
  },
  {
    weight: 1,
    arbitrary: fc.constantFrom("%", "%4", "%g1", " ", '"', "\\", "\n", "{", "你", "?", "#"),
  },
);
const raw = fc.array(piece, { maxLength: 8 }).map((p) => `/${p.join("")}`);

const isUtf8 = (path: string) => {
  try {
    decodeURIComponent(path);
    return true;
  } catch {
    return false;
  }
};

test("paths are rewritten and refused as the specification says", async () => {
  const seen = { same: 0, rewritten: 0, refused: 0 };
  await fc.assert(
    fc.property(raw, (path) => {
      const want = isUtf8(path) ? canonOracle(path) : undefined;
      const got = canonicalPath(path);
      assert.equal(got, want, path);
      seen[got === undefined ? "refused" : got === path ? "same" : "rewritten"]++;
      if (got === undefined) return;
      assert.equal(canonicalPath(got), got);
      // What passes means the same to the URL parser of the platform, which a handler may use.
      assert.equal(
        decodeURIComponent(new URL(`http://x${got}`).pathname),
        decodeURIComponent(path),
      );
    }),
    { numRuns: RUNS * 4 },
  );
  console.log("paths rewritten:", JSON.stringify(seen));
  assert.ok(Math.min(...Object.values(seen)) > RUNS / 10);
}, 120_000);

test("the path of a request target", () => {
  for (const [target, path] of [
    ["/a?b=/c", "/a"],
    ["//a", "//a"],
    ["/", "/"],
    ["*", "*"],
    ["http://h/a?x", "/a"],
    ["http://h", "/"],
    ["http://h?x=/y", "/"],
    ["/x?u=http://h/y", "/x"],
  ])
    assert.equal(pathOf(target as string), path, target);
});
