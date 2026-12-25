// biome-ignore-all lint/suspicious/noExplicitAny: types can't describe randomly combined steps
import { test } from "bun:test";
import assert from "node:assert/strict";
import * as fc from "fast-check";
import { createApp, HttpError, routes, wrap } from "../src/index.ts";
import { reserved } from "../src/request/pipeline.ts";

const RUNS = Number(process.env.RUNS ?? 1000);
const { get, group } = routes();
const silent = { info() {}, warn() {}, error() {} };

type GuardKind = "pass" | "data" | "refuse" | "junk" | "asyncPass" | "asyncRefuse";
type WrapKind = "through" | "answer" | "refuseBefore" | "refuseAfter" | "recover" | "twice";
type Step = { type: "guard"; kind: GuardKind } | { type: "wrap"; kind: WrapKind };

const step: fc.Arbitrary<Step> = fc.oneof(
  fc.record({
    type: fc.constant("guard" as const),
    kind: fc.constantFrom<GuardKind>(
      "pass",
      "pass",
      "data",
      "data",
      "asyncPass",
      "refuse",
      "asyncRefuse",
      "junk",
    ),
  }),
  fc.record({
    type: fc.constant("wrap" as const),
    kind: fc.constantFrom<WrapKind>(
      "through",
      "through",
      "through",
      "answer",
      "refuseBefore",
      "refuseAfter",
      "recover",
      "twice",
    ),
  }),
);
// The steps are spread over two groups and the route.
const layers = fc.tuple(
  fc.array(step, { maxLength: 3 }),
  fc.array(step, { maxLength: 3 }),
  fc.array(step, { maxLength: 3 }),
);

test("any mix of guards and wraps keeps the order and rejections", async () => {
  const seen = { handled: 0, blocked: 0 };
  await fc.assert(
    fc.asyncProperty(layers, async ([outer, inner, own]) => {
      const all = [...outer, ...inner, ...own];
      const log: string[] = [];
      const passed: number[] = [];
      let index = 0;
      const build = (s: Step) => {
        const i = index++;
        if (s.type === "guard") {
          const run = (c: object) => {
            log.push(`guard ${i}`);
            // Everything that earlier steps added can be read here.
            for (const earlier of passed) assert.equal((c as any)[`d${earlier}`], earlier);
            if (s.kind.endsWith("efuse")) throw new HttpError(401);
            if (s.kind === "junk") return false as unknown as object;
            if (s.kind === "data") {
              passed.push(i);
              return { [`d${i}`]: i };
            }
            return undefined;
          };
          return s.kind.startsWith("async")
            ? async (c: object) => {
                await null;
                return run(c);
              }
            : run;
        }
        return wrap(async (_c, next) => {
          log.push(`enter ${i}`);
          try {
            if (s.kind === "answer") return new Response("wrap");
            if (s.kind === "refuseBefore") throw new HttpError(403);
            if (s.kind === "recover") return await next().catch(() => new Response("recovered"));
            const response = await next();
            if (s.kind === "refuseAfter") throw new HttpError(403);
            if (s.kind === "twice") return await next();
            return response;
          } finally {
            log.push(`exit ${i}`);
          }
        });
      };
      const [a, b, c] = [outer, inner, own].map((list) => list.map(build));
      const draft = (c as any[]).reduce(
        (r, step) => (typeof step === "function" ? r.use(step) : r.wrap(step)),
        get("/"),
      );
      const route = draft.handle(() => {
        log.push("handler");
        return new Response("handler");
      });
      const app = createApp([group("/", a as any, [group("/x", b as any, [route])])], {
        logger: silent,
      });
      const response = await app.fetch(new Request("http://localhost/x"));

      const handled = log.filter((entry) => entry === "handler").length;
      assert.ok(handled <= 1, "The handler ran more than once");
      seen[handled ? "handled" : "blocked"]++;

      // Each step starts at most once, in the order of declaration.
      const started = log
        .filter((e) => e.startsWith("guard") || e.startsWith("enter"))
        .map((e) => Number(e.split(" ")[1]));
      assert.deepEqual(
        started,
        started.map((_, i) => i),
        "The steps didn't run in order",
      );

      // Every wrap that was entered is left again, from the inside out.
      const open: string[] = [];
      for (const entry of log) {
        const [what, id] = entry.split(" ");
        if (what === "enter") open.push(id as string);
        if (what === "exit")
          assert.equal(open.pop(), id, "Wraps were entered and left in the wrong order");
      }
      assert.equal(open.length, 0);

      const stopper = all.findIndex(
        (s) =>
          (s.type === "guard" && (s.kind.endsWith("efuse") || s.kind === "junk")) ||
          (s.type === "wrap" && (s.kind === "answer" || s.kind === "refuseBefore")),
      );
      if (stopper === -1) {
        assert.equal(handled, 1, "No step rejected the request, but the handler didn't run");
      } else {
        assert.equal(handled, 0, "A rejected request ran the handler");
        assert.equal(started.length, stopper + 1, "Later steps ran after a rejection");
        // Only a wrap that responds on purpose or catches the error can make a rejected request
        // succeed.
        const converts = all
          .slice(0, stopper + 1)
          .some((s) => s.type === "wrap" && (s.kind === "answer" || s.kind === "recover"));
        if (!converts)
          assert.ok(response.status >= 400, `A rejected request returned ${response.status}`);
      }
    }),
    { numRuns: RUNS },
  );
  assert.ok(Math.min(seen.handled, seen.blocked) > RUNS / 10);
}, 60_000);

test("a plain object from a step adds only its own fields, and reserved fields are always rejected", async () => {
  const seen = { merged: 0, refused: 0 };
  const names = fc.constantFrom("user", "toString", "constructor", "__proto__", ...reserved);
  const data = fc.uniqueArray(fc.tuple(names, fc.jsonValue()), {
    selector: ([name]) => name,
    maxLength: 3,
  });
  await fc.assert(
    fc.asyncProperty(data, fc.constantFrom("guard", "wrap"), async (entries, type) => {
      // As with JSON.parse, __proto__ is an ordinary field here.
      const added = Object.fromEntries(entries);
      let received: object | undefined;
      const step: any = type === "guard" ? () => added : wrap<any>((_c, next) => next(added));
      const draft: any = get("/");
      const route = (type === "guard" ? draft.use(step) : draft.wrap(step)).handle((c: object) => {
        received = c;
        return new Response();
      });
      const { status } = await createApp([route], { logger: silent }).fetch(
        new Request("http://localhost/"),
      );

      const forbidden = entries.some(([name]) => [...reserved, "__proto__"].includes(name));
      seen[forbidden ? "refused" : "merged"]++;
      assert.equal(status, forbidden ? 500 : 200);
      assert.equal(received === undefined, forbidden);
      if (received === undefined) return;
      assert.equal(Object.getPrototypeOf(received), Object.prototype);
      assert.deepEqual(
        new Set(Object.keys(received)),
        new Set([...reserved, ...Object.keys(added)]),
      );
      for (const [name, value] of entries) assert.equal((received as any)[name], value);
    }),
    { numRuns: RUNS },
  );
  assert.ok(Math.min(seen.merged, seen.refused) > RUNS / 10);
}, 60_000);
