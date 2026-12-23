import { expect, test } from "bun:test";
import {
  createApp,
  HttpError,
  type Logger,
  type Middleware,
  route,
  type StandardSchemaV1,
  toProblemResponse,
  validate,
  validateBody,
  validateQuery,
} from "../src/index.ts";

type User = { name: string };

const userSchema: StandardSchemaV1<unknown, User> = {
  "~standard": {
    version: 1,
    vendor: "test",
    validate: (value) =>
      typeof (value as Partial<User> | null)?.name === "string"
        ? { value: value as User }
        : { issues: [{ message: "name 必須是字串", path: [{ key: "name" }] }] },
  },
};
const anything: StandardSchemaV1<unknown, Record<string, unknown>> = {
  "~standard": {
    version: 1,
    vendor: "test",
    validate: (value) => ({ value: value as Record<string, unknown> }),
  },
};

const logged: string[] = [];
const logger: Logger = { info() {}, warn() {}, error: (message) => logged.push(message) };

const app = createApp({
  logger,
  routes: [
    route(
      "POST",
      "/users",
      {
        maxBodyBytes: 32,
        middleware: [validateBody(userSchema)],
      },
      (_request, _params, { body }) => new Response(body.name),
    ),
    route(
      "GET",
      "/search",
      {
        middleware: [validateQuery(anything)],
      },
      (_request, _params, { query }) => Response.json(query),
    ),
    route("GET", "/users/:id", async (_request, params) => {
      await validate(userSchema, params);
      return new Response();
    }),
    route("GET", "/missing", () => {
      throw new HttpError(404, { detail: "找不到使用者", extensions: { id: 7, status: 200 } });
    }),
    route("GET", "/down", () => {
      throw new HttpError(503, { cause: new Error("secret") });
    }),
  ],
});

const post = (body: BodyInit, contentType = "application/json") =>
  app.fetch(
    new Request("http://localhost/users", {
      method: "POST",
      headers: { "content-type": contentType },
      body,
    }),
  );
const get = (path: string) => app.fetch(new Request(`http://localhost${path}`));

test("驗證通過的 body 交給 handler", async () => {
  const response = await post('{"name":"ann"}', "application/merge-patch+json; charset=utf-8");
  expect(await response.text()).toBe("ann");
});

test.each([
  ["非 JSON 的 Content-Type", "{}", "text/plain", 415],
  ["JSON 格式錯誤", "{", "application/json", 400],
  ["超過大小上限", JSON.stringify({ name: "a".repeat(40) }), "application/json", 413],
])("%s", async (_name, body, contentType, status) => {
  const response = await post(body, contentType);
  expect(response.status).toBe(status);
  expect(response.headers.get("content-type")).toBe("application/problem+json");
});

test("沒有 Content-Length 的 body 一樣受大小限制", async () => {
  const chunk = new TextEncoder().encode("a".repeat(20));
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(chunk);
      controller.enqueue(chunk);
      controller.close();
    },
  });
  expect((await post(stream)).status).toBe(413);
});

test("不符合 schema 回 422 並列出欄位", async () => {
  const response = await post("{}");
  expect(response.status).toBe(422);
  expect(await response.json()).toMatchObject({
    errors: [{ path: ["name"], message: "name 必須是字串" }],
  });
  expect((await get("/users/1")).status).toBe(422);
});

test("query 的重複名稱是陣列", async () => {
  const response = await get("/search?q=soy&tag=a&tag=b");
  expect(await response.json()).toEqual({ q: "soy", tag: ["a", "b"] });
});

test("HttpError 轉成 problem+json，extensions 不能蓋掉標準欄位", async () => {
  logged.length = 0;
  const response = await get("/missing");
  expect(await response.json()).toEqual({
    type: "about:blank",
    title: "Not Found",
    status: 404,
    detail: "找不到使用者",
    id: 7,
  });
  expect(logged).toHaveLength(0);
});

test("5xx 寫 log，cause 不回給用戶端", async () => {
  logged.length = 0;
  const response = await get("/down");
  expect(response.status).toBe(503);
  expect(await response.text()).not.toContain("secret");
  expect(logged).toHaveLength(1);
});

test("middleware 可以轉換領域錯誤", async () => {
  class Conflict extends Error {}
  const mapErrors: Middleware = async (_request, next) => {
    try {
      return await next();
    } catch (error) {
      if (error instanceof Conflict) return toProblemResponse(new HttpError(409));
      throw error;
    }
  };
  const mapped = createApp({
    middleware: [mapErrors],
    routes: [
      route("GET", "/", () => {
        throw new Conflict();
      }),
    ],
  });
  expect((await mapped.fetch(new Request("http://localhost/"))).status).toBe(409);
});

test("HttpError 只接受 4xx 與 5xx", () => {
  expect(() => new HttpError(200)).toThrow(RangeError);
});

// 以下只做型別檢查，不會執行。
export function typeChecks() {
  const middleware = [validateBody(userSchema), validateQuery(anything)] as const;
  route("POST", "/", { middleware }, (_request, _params, { body, query }) =>
    Response.json([body.name, query.q]),
  );

  route("POST", "/", { middleware: [validateBody(userSchema)] }, (_r, _p, context) => {
    // @ts-expect-error body 的型別來自 schema，沒有 missing
    return Response.json(context.body.missing);
  });
}
