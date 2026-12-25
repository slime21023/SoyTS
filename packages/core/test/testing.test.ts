import { expect, test } from "bun:test";
import { type Base, HttpError, type Logger, routes, type StandardSchemaV1 } from "../src/index.ts";
import { send } from "../src/testing.ts";

type SignedIn = Base & { user: string };
const silent: Logger = { info() {}, warn() {}, error() {} };
const named: StandardSchemaV1<unknown, { name: string }> = {
  "~standard": {
    version: 1,
    vendor: "test",
    validate: (value) =>
      typeof (value as { name?: unknown }).name === "string"
        ? { value: value as { name: string } }
        : { issues: [{ message: "name must be a string" }] },
  },
};

const rename = routes<SignedIn>()
  .post("/items/:id")
  .body(named)
  .use((c) => {
    if (c.params.id === "0") throw new HttpError(404);
  })
  .handle((c) => Response.json([c.user, c.params.id, c.body.name]));

test("outer data is given directly, and validation, steps, and error handling run as usual", async () => {
  const given = { user: "ann" };
  const ok = await send(rename, { given, params: { id: "a/b ?" }, body: { name: "x" } });
  expect(await ok.json()).toEqual(["ann", "a/b ?", "x"]);
  expect((await send(rename, { given, params: { id: "1" }, body: {} })).status).toBe(422);
  expect((await send(rename, { given, params: { id: "0" }, body: { name: "x" } })).status).toBe(
    404,
  );
});

test("sends a query and headers, and keeps the route's own limits", async () => {
  const { get, post } = routes();
  const echo = get("/", { bypasses: ["/admin"] }).handle((c) =>
    Response.json([new URL(c.request.url).search, c.request.headers.get("x-a")]),
  );
  expect(await (await send(echo)).json()).toEqual(["", null]);
  const response = await send(echo, { query: { q: "a b" }, headers: { "x-a": "1" } });
  expect(await response.json()).toEqual(["?q=a+b", "1"]);

  const small = post("/", { maxBodyBytes: 4 }).handle(
    async (c) => new Response(await c.request.text()),
  );
  expect((await send(small, { body: "too long" })).status).toBe(413);
  const broken = get("/").handle(() => {
    throw new Error("x");
  });
  expect((await send(broken, {}, { logger: silent })).status).toBe(500);
});

test("parameters of outer prefixes and * parameters", async () => {
  type Team = Base & { params: { team: string } };
  const { get } = routes<Team>();
  const root = get("/").handle((c) => new Response(c.params.team));
  const file = get("/files/*path").handle((c) => new Response(`${c.params.team}:${c.params.path}`));
  expect(await (await send(root, { params: { team: "soy" } })).text()).toBe("soy");
  const params = { team: "soy", path: "a/b.txt" };
  expect(await (await send(file, { params })).text()).toBe("soy:a/b.txt");
});

export function typeChecks() {
  // @ts-expect-error user is missing
  send(rename, { params: { id: "1" } });
  // @ts-expect-error the path parameter is missing
  send(rename, { given: { user: "ann" } });
  // @ts-expect-error both are missing
  send(rename);
}
