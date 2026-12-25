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
        : { issues: [{ message: `收到 ${id}`, path: ["id"] }] };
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

test("只送出宣告過的欄位，保留狀態碼與 header", async () => {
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

test("不符合 schema 時交易會 rollback，回 500 且不透露內容", async () => {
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
    "不符合 responses。資料不符合格式：id",
  );
});

test("繞過型別回傳沒過濾的 Response 也送不出去", async () => {
  const route = get("/", { responses: { 200: Id } }).handle((() => Response.json(row)) as never);
  const { response, text } = await call(route as never);
  expect(response.status).toBe(500);
  expect(text).not.toContain("secret");
});

test("繞過型別用了沒宣告的狀態碼，或直接回傳資料，都回 500", async () => {
  for (const result of [reply(201, row), row]) {
    const route = get("/", { responses: { 200: Id } }).handle((() => result) as never);
    const { response, text } = await call(route as never);
    expect(response.status).toBe(500);
    expect(text).not.toContain("secret");
  }
});

test("204 宣告 schema 時，建立 app 就報錯", () => {
  const route = get("/", { responses: { 204: Id } }).handle(() => reply(204, row));
  expect(() => createApp([route])).toThrow("GET / 的 204 沒有 body");
});

test("只寫說明的狀態碼可以直接回傳 Response", async () => {
  const route = get("/", { responses: { 200: Id, 304: "未變更" } }).handle(
    () => new Response(null, { status: 304 }),
  );
  expect((await call(route as never)).response.status).toBe(304);
});
