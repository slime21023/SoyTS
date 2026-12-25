import { test } from "bun:test";
import assert from "node:assert/strict";
import * as fc from "fast-check";
import {
  type AuditedRoute,
  audit,
  auditScopes,
  GuardBypassError,
  type Zone,
} from "../../src/router/audit.ts";
import { dispatch } from "../../src/router/dispatch.ts";
import { createMatcher } from "../../src/router/matcher.ts";
import { parsePattern } from "../../src/router/pattern.ts";
import { buildTries } from "../../src/router/trie.ts";
import { auditOracle, auditScopesOracle, dispatchOracle } from "./oracle/oracle.ts";

const RUNS = Number(process.env.RUNS ?? 1500);
const TIMEOUT = 120_000;

const parts = fc.array(fc.constantFrom("a", "b", ":"), { maxLength: 3 });
const join = (segs: string[]) => segs.map((x, i) => (x === ":" ? `/:p${i}` : `/${x}`)).join("");
const pattern = fc
  .tuple(parts, fc.constantFrom("", "", "/*rest"))
  .map(([segs, end]) => join(segs) + end || "/");
const unique = (max: number) => fc.uniqueArray(pattern, { maxLength: max });
const somePath = fc
  .array(fc.constantFrom("a", "b", "z", ""), { maxLength: 4 })
  .map((segs) => `/${segs.join("/")}`);
const guardIds = fc.uniqueArray(fc.nat(2), { maxLength: 3 });
const fns = [function g0() {}, function g1() {}, function g2() {}];
const pick = (ids: number[]) => ids.map((id) => fns[id] as () => void);

test(
  "404, 405, OPTIONS, and HEAD match the specification",
  () => {
    const seen: Record<string, number> = { handle: 0, describe: 0, notAllowed: 0, notFound: 0 };
    const tables = fc.record(
      { GET: unique(3), POST: unique(3), DELETE: unique(2), OPTIONS: unique(1) },
      { requiredKeys: [] },
    );
    fc.assert(
      fc.property(tables, fc.array(somePath, { minLength: 3, maxLength: 6 }), (table, paths) => {
        const routes = Object.entries(table).flatMap(([method, list]) =>
          (list as string[]).map((path, handler) => ({ method, path, handler })),
        );
        const parsed = Object.fromEntries(
          Object.entries(table).map(([m, list]) => [m, (list as string[]).map(parsePattern)]),
        );
        const match = createMatcher(
          buildTries(routes),
          routes.map((item) => item.handler),
        );
        const methods = [...new Set(routes.map((item) => item.method))];
        for (const path of paths) {
          for (const method of ["GET", "HEAD", "POST", "DELETE", "OPTIONS", "PATCH"]) {
            const got = dispatch(match, methods, method, path);
            seen[got.kind] = (seen[got.kind] ?? 0) + 1;
            const plain = got.kind === "handle" ? { kind: got.kind, id: got.match.handler } : got;
            assert.deepEqual(plain, dispatchOracle(parsed, method, path), `${method} ${path}`);
          }
        }
      }),
      { numRuns: RUNS },
    );
    assert.ok(Math.min(...Object.values(seen)) > RUNS / 10);
  },
  TIMEOUT,
);

test(
  "the route audit accepts the same cases as the specification",
  () => {
    const seen = { ok: 0, bypass: 0 };
    const ending = fc.constantFrom("", "", "/", "/*rest");
    const routes = fc.array(
      fc.record({
        pattern: fc.tuple(parts, ending).map(([p, e]) => parsePattern(join(p) + e || "/")),
        guards: guardIds,
      }),
      { maxLength: 4 },
    );
    const zones = fc.array(
      fc.record({
        prefix: fc
          .array(fc.constantFrom("a", "b", ":"), { maxLength: 2 })
          .map((p) => (p.length ? parsePattern(join(p)).segs : [])),
        guards: guardIds,
      }),
      { maxLength: 3 },
    );
    fc.assert(
      fc.property(routes, zones, (routes, zones) => {
        const expected = auditOracle(routes, zones);
        seen[expected ? "ok" : "bypass"]++;
        const check = () =>
          audit(
            routes.map(
              (r): AuditedRoute => ({ ...r, label: "", guards: pick(r.guards), bypasses: [] }),
            ),
            zones.map((z): Zone => ({ ...z, label: "zone", guards: pick(z.guards) })),
          );
        if (expected) check();
        else assert.throws(check, GuardBypassError);
      }),
      { numRuns: RUNS },
    );
    assert.ok(Math.min(seen.ok, seen.bypass) > RUNS / 10);
  },
  TIMEOUT,
);

test(
  "overlapping scopes are accepted in the same cases as in the specification",
  () => {
    const seen = { ok: 0, refused: 0 };
    const scopes = fc.uniqueArray(
      fc.record({ path: pattern, guards: fc.uniqueArray(fc.nat(1), { maxLength: 2 }) }),
      { minLength: 2, maxLength: 5, selector: (s) => s.path },
    );
    fc.assert(
      fc.property(scopes, (scopes) => {
        const list = scopes.map(({ path, guards }) => ({
          pattern: parsePattern(path),
          guards,
          label: path,
        }));
        const expected = auditScopesOracle(list);
        seen[expected ? "ok" : "refused"]++;
        const check = () => auditScopes(list.map((s) => ({ ...s, guards: pick(s.guards) })));
        if (expected) check();
        else assert.throws(check, GuardBypassError);
      }),
      { numRuns: RUNS },
    );
    assert.ok(Math.min(seen.ok, seen.refused) > RUNS / 20);
  },
  TIMEOUT,
);
