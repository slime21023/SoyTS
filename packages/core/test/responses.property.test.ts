import { test } from "bun:test";
import assert from "node:assert/strict";
import * as fc from "fast-check";
import { createApp, HttpError, requestLog, routes, wrap } from "../src/index.ts";

const RUNS = Number(process.env.RUNS ?? 1000);
const { get, group } = routes();

const text = fc.string({ maxLength: 8 });
const headers = fc.dictionary(fc.constantFrom("x-a", "content-type", "bad name", "x-b"), text, {
  maxKeys: 2,
});
/** One way a handler can end. `same` means every request gets the same object. */
const outcome = fc.oneof(
  fc.record({ kind: fc.constant("response" as const), body: fc.option(text), same: fc.boolean() }),
  fc.record({
    kind: fc.constant("httpError" as const),
    status: fc.integer({ min: 400, max: 599 }),
    extensions: fc.dictionary(text, fc.anything({ withBigInt: true })),
    headers,
  }),
  fc.record({ kind: fc.constant("throw" as const), value: fc.anything() }),
  fc.record({ kind: fc.constant("return" as const), value: fc.anything() }),
  fc.constant({ kind: "networkError" as const }),
);

test("whatever a handler returns or throws, there's a valid response with a request ID", async () => {
  const seen = { ok: 0, client: 0, server: 0 };
  await fc.assert(
    fc.asyncProperty(outcome, fc.constantFrom("GET", "HEAD"), async (o, method) => {
      const shared = o.kind === "response" ? new Response(o.body) : undefined;
      let valid = true;
      const handler = () => {
        if (o.kind === "response") return o.same && shared ? shared : new Response(o.body);
        if (o.kind === "networkError") return Response.error();
        if (o.kind === "return") return o.value as Response;
        if (o.kind === "throw") throw o.value;
        try {
          new Headers(o.headers);
        } catch {
          valid = false;
        }
        throw new HttpError(o.status, o);
      };
      const errors: unknown[] = [];
      const logger = { info() {}, warn() {}, error: (_: string, f?: object) => errors.push(f) };
      const app = createApp([get("/").handle(handler)], { logger });

      for (const attempt of [1, 2]) {
        errors.length = 0;
        const response = await app.fetch(
          new Request("http://localhost/", { method, headers: { "x-request-id": "id-1" } }),
        );
        assert.equal(response.headers.get("x-request-id"), "id-1");
        // A Response with a body can be sent only once. The second time is a server error.
        const spent = o.kind === "response" && o.same && o.body !== null && attempt === 2;
        const want: number =
          o.kind === "response" && !spent ? 200 : o.kind === "httpError" && valid ? o.status : 500;
        assert.equal(response.status, want);
        assert.equal(errors.length, want >= 500 ? 1 : 0, "A 5xx must be logged exactly once");
        seen[want < 400 ? "ok" : want < 500 ? "client" : "server"]++;

        if (method === "HEAD") assert.equal(response.body, null);
        else if (want === 200) {
          assert.equal(await response.text(), o.kind === "response" ? (o.body ?? "") : "");
        } else {
          assert.equal(response.headers.get("content-type"), "application/problem+json");
          assert.equal((await response.json()).status, want);
        }
      }
    }),
    { numRuns: RUNS },
  );
  assert.ok(Math.min(...Object.values(seen)) > RUNS / 10);
}, 60_000);

test("any mix of failures, wraps, and disconnects is logged exactly as often as it should be", async () => {
  const seen = { logged: 0, quiet: 0 };
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom("ok", "error", "http404", "http502", "hang"),
      fc.constantFrom("none", "to200", "to503"),
      fc.constantFrom("never", "before", "during"),
      async (result, convert, leaves) => {
        const errors: unknown[] = [];
        const statuses: unknown[] = [];
        const client = new AbortController();
        if (leaves === "before") client.abort();
        const converting = wrap(async (_c, next) => {
          if (convert === "none") return await next();
          return await next().catch(
            () => new Response(null, { status: convert === "to200" ? 200 : 503 }),
          );
        });
        const route = get("/")
          .wrap(converting)
          .handle(async (c) => {
            if (leaves === "during") client.abort();
            if (result === "error") throw new Error("boom");
            if (result === "http404") throw new HttpError(404);
            if (result === "http502") throw new HttpError(502);
            if (result === "hang") await new Promise(() => {});
            return new Response(c.requestId);
          });
        const logger = {
          info: (_: string, f?: Record<string, unknown>) => void statuses.push(f?.status),
          warn() {},
          error: (_: string, f?: object) => void errors.push(f),
        };
        const app = createApp([group("/", [requestLog({ logger })], [route])], {
          logger,
          timeoutMs: 10,
        });
        const { status } = await app.fetch(
          new Request("http://localhost/", { signal: client.signal }),
        );

        const wanted = status >= 500 && leaves === "never" ? 1 : 0;
        assert.equal(errors.length, wanted);
        seen[wanted ? "logged" : "quiet"]++;
        assert.equal(statuses.length, 1);
        if (statuses[0] !== status) assert.ok(statuses[0] === 499 && leaves !== "never");
      },
    ),
    { numRuns: Math.min(RUNS, 300) },
  );
  assert.ok(Math.min(seen.logged, seen.quiet) > 0);
}, 60_000);
