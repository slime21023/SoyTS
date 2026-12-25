import { test } from "bun:test";
import assert from "node:assert/strict";
import * as fc from "fast-check";
import { routes } from "../src/index.ts";
import { send } from "../src/testing.ts";

const RUNS = Number(process.env.RUNS ?? 1000);
const { get } = routes();

const value = fc.oneof(
  fc.string({ unit: "grapheme", maxLength: 6 }),
  fc.string({ unit: "binary", maxLength: 3 }),
  fc.constantFrom(
    "",
    ".",
    "..",
    "...",
    "a/b",
    "/",
    "a/",
    "/a",
    "a//b",
    "a/../b",
    "%2F",
    "%2e",
    "?",
  ),
);

/** Whether a URL segment can express this value. */
const possible = (segment: string) =>
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the server rejects control characters
  segment.isWellFormed() && !/[\0-\x1f\x7f]/.test(segment) && !/^\.{0,2}$/.test(segment);

test("path parameters of send() arrive unchanged, and values that can't be sent throw", async () => {
  const seen = { sent: 0, refused: 0 };
  await fc.assert(
    fc.asyncProperty(value, value, value, async (org, id, rest) => {
      let received: unknown;
      const route = get("/users/:id/files/*rest").handle((c) => {
        received = c.params;
        return new Response();
      });
      const params = { org, id, rest };
      const sending = send(route, { params });

      const segments = rest.split("/");
      const last = segments.pop() as string;
      // A * parameter can end with a slash, but there can't be an empty segment anywhere else.
      const ok = [org, id, ...segments].every(possible) && (last === "" || possible(last));
      seen[ok ? "sent" : "refused"]++;
      if (!ok) {
        await assert.rejects(sending, TypeError);
        assert.equal(received, undefined);
        return;
      }
      assert.equal((await sending).status, 200);
      assert.deepEqual(received, params);
    }),
    { numRuns: RUNS },
  );
  assert.ok(Math.min(seen.sent, seen.refused) > RUNS / 20, JSON.stringify(seen));
}, 60_000);
