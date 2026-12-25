// biome-ignore-all lint/suspicious/noExplicitAny: types can't describe randomly generated apps
import { test } from "bun:test";
import assert from "node:assert/strict";
import * as fc from "fast-check";
import { createApp, routes } from "../src/index.ts";

const { get, group } = routes();
const RUNS = Number(process.env.RUNS ?? 1500);
const TIMEOUT = 120_000;

const join = (segs: string[]) => segs.map((x, i) => (x === ":" ? `/:p${i}` : `/${x}`)).join("");
const guardIds = fc.uniqueArray(fc.nat(2), { maxLength: 3 });

// Generates random apps. "shared" lists the same guards on several routes, and "group" declares a
// prefix.
type Item =
  | { kind: "route"; path: string }
  | { kind: "group" | "shared"; path: string; guards: number[]; items: Item[] };

const { items } = fc.letrec<{ items: Item[]; item: Item }>((tie) => ({
  items: fc.array(tie("item"), { minLength: 1, maxLength: 3, depthIdentifier: "app" }),
  item: fc.oneof(
    { depthIdentifier: "app", maxDepth: 3 },
    fc.record({
      kind: fc.constant("route" as const),
      path: fc
        .array(fc.constantFrom("a", "b", "admin", ":"), { maxLength: 2 })
        .map((p) => join(p) || "/"),
    }),
    fc.record({
      kind: fc.constantFrom("group" as const, "group" as const, "shared" as const),
      path: fc.constantFrom("/a", "/admin", "/:z"),
      guards: guardIds,
      items: tie("items"),
    }),
  ),
}));

test(
  "in any app that can be created, requests under a protected prefix go through its guards",
  async () => {
    const seen = { built: 0, refused: 0, guarded: 0 };
    const requests = fc.array(fc.array(fc.constantFrom("a", "b", "admin", "z"), { maxLength: 4 }), {
      minLength: 20,
      maxLength: 20,
    });
    await fc.assert(
      fc.asyncProperty(items, requests, async (items, paths) => {
        let ran: number[] = [];
        const guards = [0, 1, 2].map((id) => () => void ran.push(id));
        const claims: { prefix: string[]; guards: number[] }[] = [];
        let serial = 0;
        // Parameter names in a path have to be unique.
        const rename = (p: string) => p.replace(/:\w+/g, () => `:v${serial++}`);
        const declare = (list: Item[], prefix: string, outer: number[], own: number[]): any[] =>
          list.flatMap((item) => {
            if (item.kind === "route") {
              const draft = own.reduce(
                (r: any, g) => r.use(guards[g]),
                get(rename(item.path) as any),
              );
              return draft.handle(() => new Response("handler"));
            }
            if (item.kind === "shared") {
              return declare(item.items, prefix, outer, [...own, ...item.guards]);
            }
            {
              const added = [...own, ...item.guards];
              const full = prefix + item.path;
              claims.push({ prefix: full.slice(1).split("/"), guards: [...outer, ...added] });
              return group(
                rename(item.path),
                added.map((g) => guards[g]) as any,
                declare(item.items, full, [...outer, ...added], []),
              );
            }
          });
        let app: ReturnType<typeof createApp>;
        try {
          app = createApp(declare(items, "", [], []));
        } catch (error) {
          assert.ok(
            !(error instanceof TypeError),
            `Unexpected error while creating the app: ${(error as Error).message}`,
          );
          seen.refused++;
          return;
        }
        seen.built++;
        for (const segs of paths) {
          ran = [];
          // These apps have no POST routes, so this also covers 405.
          const response = await app.fetch(
            new Request(`http://localhost/${segs.join("/")}`, {
              method: segs.length % 2 ? "GET" : "POST",
            }),
          );
          assert.ok(response.status < 500);
          for (const { prefix, guards } of claims) {
            const under =
              prefix.length <= segs.length && prefix.every((x, i) => x[0] === ":" || x === segs[i]);
            if (!under) continue;
            if (guards.length) seen.guarded++;
            assert.ok(
              guards.every((g) => ran.includes(g)),
              `/${segs.join("/")} bypassed the guards of /${prefix.join("/")}`,
            );
          }
        }
      }),
      { numRuns: RUNS },
    );
    console.log(
      `apps: ${seen.built} created, ${seen.refused} rejected; ${seen.guarded} protected requests checked`,
    );
    assert.ok(Math.min(seen.built, seen.refused, seen.guarded) > RUNS / 10);
  },
  TIMEOUT,
);
