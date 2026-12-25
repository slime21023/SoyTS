import { test } from "bun:test";
import assert from "node:assert/strict";
import * as fc from "fast-check";
import { plainAddress } from "../src/app/connection.ts";
import { createApp, routes, type StandardSchemaV1 } from "../src/index.ts";

const RUNS = Number(process.env.RUNS ?? 1000);
const { get, post } = routes();
const silent = { info() {}, warn() {}, error() {} };
const anything: StandardSchemaV1 = {
  "~standard": { version: 1, vendor: "test", validate: (value) => ({ value }) },
};
const text = fc.string({ unit: "grapheme", maxLength: 6 });

test("every name and value of a query arrives unchanged, and repeated ones become an array in order", async () => {
  const name = fc.oneof(text, fc.constantFrom("a", "a", "b", "__proto__", "constructor"));
  await fc.assert(
    fc.asyncProperty(fc.array(fc.tuple(name, text), { maxLength: 8 }), async (pairs) => {
      let received: unknown;
      const app = createApp([
        get("/")
          .query(anything)
          .handle((c) => {
            received = c.query;
            return new Response();
          }),
      ]);
      await app.fetch(new Request(`http://localhost/?${new URLSearchParams(pairs)}`));

      const want = new Map<string, string[]>();
      for (const [key, value] of pairs) want.set(key, [...(want.get(key) ?? []), value]);
      const got = Object.entries(received as object);
      assert.deepEqual(
        new Map(got),
        new Map([...want].map(([key, all]) => [key, all.length === 1 ? all[0] : all])),
      );
    }),
    { numRuns: RUNS },
  );
}, 60_000);

test("a JSON body arrives unchanged", async () => {
  await fc.assert(
    fc.asyncProperty(fc.json(), async (body) => {
      let received: unknown;
      const app = createApp([
        post("/")
          .body(anything)
          .handle((c) => {
            received = c.body;
            return new Response();
          }),
      ]);
      const headers = { "content-type": "application/json" };
      const response = await app.fetch(
        new Request("http://localhost/", { method: "POST", headers, body }),
      );
      assert.equal(response.status, 200);
      assert.deepEqual(received, JSON.parse(body));
    }),
    { numRuns: RUNS },
  );
}, 60_000);

test("the body limit depends only on the actual size and declared length, not on the chunks", async () => {
  const seen = { 200: 0, 400: 0, 413: 0 };
  await fc.assert(
    fc.asyncProperty(
      fc.record({
        chunks: fc.array(fc.uint8Array({ maxLength: 20 }), { maxLength: 6 }),
        max: fc.nat(60),
        declared: fc.option(fc.nat(80)),
        broken: fc.boolean(),
        reads: fc.boolean(),
      }),
      async ({ chunks, max, declared, broken, reads }) => {
        let next = 0;
        const body = new ReadableStream<Uint8Array>({
          pull(controller) {
            const chunk = chunks[next++];
            if (chunk) controller.enqueue(chunk);
            else if (broken) controller.error(new Error("disconnected"));
            else controller.close();
          },
        });
        let received: Uint8Array | undefined;
        const app = createApp(
          [
            post("/").handle(async (c) => {
              if (reads) received = new Uint8Array(await c.request.arrayBuffer());
              return new Response();
            }),
          ],
          { logger: silent, maxBodyBytes: max },
        );
        const init: RequestInit & { duplex: "half" } = {
          method: "POST",
          body,
          duplex: "half",
          headers: declared === null ? {} : { "content-length": String(declared) },
        };
        const { status } = await app.fetch(new Request("http://localhost/", init));

        const all = Buffer.concat(chunks);
        const tooLarge = (declared ?? 0) > max || (reads && all.length > max);
        const want = tooLarge ? 413 : reads && broken ? 400 : 200;
        assert.equal(status, want);
        seen[want]++;
        if (want === 200 && reads) assert.ok(all.equals(received as Uint8Array));
      },
    ),
    { numRuns: RUNS },
  );
  assert.ok(Math.min(...Object.values(seen)) > RUNS / 20, JSON.stringify(seen));
}, 60_000);

test("HEAD has the same status and headers as GET, without a body", async () => {
  const header = fc.constantFrom("etag", "content-type", "content-length", "x-a");
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom(200, 201, 204, 304, 404, 500),
      fc.dictionary(header, fc.constantFrom("1", "a b")),
      text,
      async (status, headers, body) => {
        const empty = status === 204 || status === 304;
        const app = createApp([
          get("/").handle(() => new Response(empty ? null : body, { status, headers })),
        ]);
        const call = (method: string) =>
          app.fetch(
            new Request("http://localhost/", { method, headers: { "x-request-id": "id-1" } }),
          );
        const [full, head] = [await call("GET"), await call("HEAD")];
        assert.equal(head.status, full.status);
        assert.deepEqual([...head.headers], [...full.headers]);
        assert.equal(head.body, null);
      },
    ),
    { numRuns: RUNS },
  );
}, 60_000);

test("field paths reported by a schema are fully converted to JSON", async () => {
  const key = fc.oneof(text, fc.nat(), text.map(Symbol));
  const path = fc.array(fc.oneof(key, fc.record({ key })), { maxLength: 4 });
  const issue = fc.record({ message: text, path }, { requiredKeys: ["message"] });
  await fc.assert(
    fc.asyncProperty(fc.array(issue, { minLength: 1, maxLength: 4 }), async (issues) => {
      const failing: StandardSchemaV1 = {
        "~standard": { version: 1, vendor: "test", validate: () => ({ issues }) },
      };
      const app = createApp([
        get("/")
          .query(failing)
          .handle(() => new Response()),
      ]);
      const response = await app.fetch(new Request("http://localhost/"));
      assert.equal(response.status, 422);
      const { errors } = (await response.json()) as { errors: unknown };
      assert.deepEqual(
        errors,
        issues.map(({ message, path = [] }) => ({
          message,
          path: path
            .map((part) => (typeof part === "object" ? part.key : part))
            .map((part) => (typeof part === "symbol" ? String(part) : part)),
        })),
      );
    }),
    { numRuns: RUNS },
  );
}, 60_000);

test("only IPv4-mapped addresses lose ::ffff:", () => {
  fc.assert(
    fc.property(fc.ipV4(), fc.ipV6(), (v4, v6) => {
      assert.equal(plainAddress(v4), v4);
      assert.equal(plainAddress(`::ffff:${v4}`), v4);
      assert.equal(plainAddress(`::FFFF:${v4}`), v4);
      assert.equal(plainAddress("::ffff:1:2"), "::ffff:1:2");
      if (!/^::ffff:[\d.]+$/i.test(v6)) assert.equal(plainAddress(v6), v6);
    }),
    { numRuns: RUNS },
  );
});
