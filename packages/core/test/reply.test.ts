import { expect, test } from "bun:test";
import { createApp, reply, routes, type StandardSchemaV1, wrap } from "../src/index.ts";

/** Keeps only `id`, and fails if it isn't a string. */
const Id: StandardSchemaV1<{ id: string }> = {
  "~standard": {
    version: 1,
    vendor: "test",
    validate: (value) => {
      const { id } = value as { id: unknown };
      return typeof id === "string"
        ? { value: { id } }
        : { issues: [{ message: `got ${id}`, path: ["id"] }] };
    },
  },
};
const { get, post } = routes();
const row = { id: "1", passwordHash: "secret" };

async function call(route: ReturnType<ReturnType<typeof get>["handle"]>) {
  const errors: unknown[] = [];
  const logger = { ...console, error: (_: string, fields?: object) => errors.push(fields) };
  const response = await createApp([route], { logger }).fetch(
    new Request("http://x/", { method: route.method }),
  );
  return { response, errors, text: await response.text() };
}

test("sends only declared fields and keeps the status and headers", async () => {
  const route = post("/", { responses: { 201: Id } }).handle(() =>
    reply(201, row, { headers: { location: "/1" } }),
  );
  const { response, text } = await call(route as never);
  expect([response.status, response.headers.get("location"), text]).toEqual([
    201,
    "/1",
    '{"id":"1"}',
  ]);
});

test("data that doesn't match the schema rolls back and returns a 500 without details", async () => {
  const events: string[] = [];
  const transaction = wrap(async (_c, next) => {
    try {
      const response = await next();
      events.push("commit");
      return response;
    } catch (error) {
      events.push("rollback");
      throw error;
    }
  });
  const route = get("/", { responses: { 200: Id } })
    .wrap(transaction)
    .handle(() => reply(200, { ...row, id: 42 as never }));
  const { response, text, errors } = await call(route as never);
  expect(response.status).toBe(500);
  expect(text).not.toContain("42");
  expect(events).toEqual(["rollback"]);
  expect(String((errors[0] as { error: Error }).error)).toContain(
    "doesn't match responses. Data doesn't match the schema: id",
  );
});

test("an unfiltered Response that gets past the types isn't sent", async () => {
  const route = get("/", { responses: { 200: Id } }).handle((() => Response.json(row)) as never);
  const { response, text } = await call(route as never);
  expect(response.status).toBe(500);
  expect(text).not.toContain("secret");
});

test("an undeclared status or plain data that gets past the types returns a 500", async () => {
  for (const result of [reply(201, row), row]) {
    const route = get("/", { responses: { 200: Id } }).handle((() => result) as never);
    const { response, text } = await call(route as never);
    expect(response.status).toBe(500);
    expect(text).not.toContain("secret");
  }
});

test("creating the app throws if a 204 has a schema", () => {
  const route = get("/", { responses: { 204: Id } }).handle(() => reply(204, row));
  expect(() => createApp([route])).toThrow("GET /: 204 has no body");
});

test("a status with only a description can return a Response", async () => {
  const route = get("/", { responses: { 200: Id, 304: "Not modified" } }).handle(
    () => new Response(null, { status: 304 }),
  );
  expect((await call(route as never)).response.status).toBe(304);
});
