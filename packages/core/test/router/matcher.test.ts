import { test } from "bun:test";
import assert from "node:assert/strict";
import { createMatcher } from "../../src/router/matcher.ts";
import { buildTries, type RouteDef } from "../../src/router/trie.ts";

const createRouter = <H>(routes: readonly (RouteDef & { handler: H })[]) =>
  createMatcher(
    buildTries(routes),
    routes.map((item) => item.handler),
  );

const names = (...paths: string[]) =>
  createRouter(paths.map((path) => ({ method: "GET", path, handler: path })));

test("static beats param beats catch-all, at the first difference, with backtracking", () => {
  const match = names("/:lang/docs", "/en/*rest", "/en/:page/edit");
  assert.equal(match("GET", "/en/docs")?.handler, "/en/*rest");
  assert.equal(match("GET", "/fr/docs")?.handler, "/:lang/docs");
  assert.equal(match("GET", "/en/home/edit")?.handler, "/en/:page/edit");
  assert.equal(match("GET", "/en/home/view")?.handler, "/en/*rest");
});

test("slashes are significant and an encoded slash is data", () => {
  const match = names("/a", "/b/", "/f/:name", "/f/*rest");
  assert.equal(match("GET", "/a/"), undefined);
  assert.equal(match("GET", "/b"), undefined);
  assert.equal(match("GET", "a"), undefined);
  assert.deepEqual(match("GET", "/f/x%2Fy"), { handler: "/f/:name", params: { name: "x/y" } });
  assert.deepEqual(match("GET", "/f/"), { handler: "/f/*rest", params: { rest: "" } });
});

test("methods are separate tables", () => {
  const match = createRouter([
    { method: "GET", path: "/a", handler: 1 },
    { method: "POST", path: "/a", handler: 2 },
  ]);
  assert.equal(match("POST", "/a")?.handler, 2);
  assert.equal(match("PUT", "/a"), undefined);
});

test("conflicts name both routes", () => {
  assert.throws(() => names("/u/:id", "/u/:name"), /"GET \/u\/:id" and "GET \/u\/:name"/);
});

test("patterns outside the specification are rejected", () => {
  const bad = [
    "a",
    "/a//b",
    "/*rest/a",
    "/:",
    "/:a/:a",
    "/:__proto__",
    "/:a-b",
    "/a?",
    "/你",
    "/..",
    '/"',
    "/%2f",
    "/a*",
  ];
  for (const path of bad) assert.throws(() => names(path), SyntaxError, path);
});

test("thousands of routes and 60 parameters still compile", () => {
  const many = Array.from({ length: 5000 }, (_, i) => `/r${i}/:id/x${i % 7}`);
  assert.equal(names(...many)("GET", "/r4321/9/x2")?.handler, "/r4321/:id/x2");
  const deep = "/:p"
    .repeat(60)
    .split("/")
    .slice(1)
    .map((p, i) => `/${p}${i}`)
    .join("");
  assert.equal(names(deep)("GET", "/v".repeat(60))?.params.p59, "v");
});
