import { test } from "bun:test";
import assert from "node:assert/strict";
import * as fc from "fast-check";
import { createMatcher, decode } from "../../src/router/matcher.ts";
import { parsePattern } from "../../src/router/pattern.ts";
import { buildTries, RouteConflictError, type RouteDef } from "../../src/router/trie.ts";
import { oracle } from "./oracle/oracle.ts";

const RUNS = Number(process.env.RUNS ?? 1500);

// A small alphabet makes routes share prefixes, overlap and conflict often.
const word = fc.constantFrom(
  "a",
  "b",
  "ab",
  "abc",
  "abd",
  "ba",
  "bab",
  "users",
  "user",
  "x.y",
  "%2F",
);
const seg = fc.oneof({ weight: 3, arbitrary: word }, { weight: 2, arbitrary: fc.constant(":") });
const pattern = fc
  .tuple(fc.array(seg, { maxLength: 5 }), fc.constantFrom("", "", "", "/", "/*"))
  .map(([segs, end]) => {
    const parts = segs.map((s, i) => (s === ":" ? `/:p${i}` : `/${s}`)).join("");
    return end === "/*" ? `${parts}/*rest` : parts + end || "/";
  });
const table = fc.oneof(
  { weight: 3, arbitrary: fc.array(pattern, { minLength: 1, maxLength: 12 }) },
  { weight: 1, arbitrary: fc.array(pattern, { minLength: 30, maxLength: 80 }) },
);
const text = fc.oneof(
  word,
  fc.constantFrom("", "", "z", "%", "%E4%BD%A0", "%zz", "你", "__proto__", "constructor"),
);

// Half of the paths come from a route in the table, so that most of them get deep into the trie.
const pathFor = (patterns: string[]) =>
  fc.oneof(
    fc.array(text, { maxLength: 7 }).map((s) => `/${s.join("/")}`),
    fc
      .tuple(fc.constantFrom(...patterns), fc.array(text, { minLength: 7, maxLength: 7 }))
      .map(([p, fill]) =>
        p
          .split("/")
          .map((s, i) => (s[0] === ":" || s[0] === "*" ? (fill[i % 7] as string) : s))
          .join("/"),
      ),
  );

const scenario = table.chain((patterns) =>
  fc.record({
    patterns: fc.constant(patterns),
    paths: fc.array(pathFor(patterns), { minLength: 5, maxLength: 20 }),
  }),
);

const define = (patterns: string[]) =>
  patterns.map((path, id) => ({ method: "GET", path, handler: id }));
const createRouter = (routes: (RouteDef & { handler: number })[]) =>
  createMatcher(
    buildTries(routes),
    routes.map((item) => item.handler),
  );

test("conflicts are reported exactly when the specification has one", async () => {
  await fc.assert(
    fc.property(table, (patterns) => {
      const { conflict } = oracle(patterns.map(parsePattern));
      if (conflict) assert.throws(() => createRouter(define(patterns)), RouteConflictError);
      else createRouter(define(patterns));
    }),
    { numRuns: RUNS },
  );
}, 120_000);

test("the matcher agrees with the specification", async () => {
  const seen = { hit: 0, miss: 0 };
  await fc.assert(
    fc.property(scenario, ({ patterns, paths }) => {
      // Drop routes that conflict with an earlier one, keep the rest.
      const shapes = new Set<string>();
      const kept = patterns.filter((p) => {
        const { segs, wild } = parsePattern(p);
        const shape = JSON.stringify([segs, wild]);
        return !shapes.has(shape) && shapes.add(shape);
      });
      const parsed = kept.map(parsePattern);
      const { conflict, match } = oracle(parsed);
      assert.equal(conflict, false);
      const router = createRouter(define(kept));

      for (const path of paths) {
        const want = match(path);
        want ? seen.hit++ : seen.miss++;
        const expected = want && {
          handler: want.id,
          params: Object.fromEntries(
            (parsed[want.id] as (typeof parsed)[number]).names.map((n, i) => [
              n,
              decode(want.caps[i] as string),
            ]),
          ),
        };
        assert.deepEqual(router("GET", path), expected, path);
      }
    }),
    { numRuns: RUNS },
  );
  console.log(`paths compared: ${seen.hit} matched, ${seen.miss} not matched`);
  assert.ok(Math.min(seen.hit, seen.miss) > RUNS, "the generator must produce both outcomes");
}, 120_000);
