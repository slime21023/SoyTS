import { expect, test } from "bun:test";
import {
  createApp,
  HttpError,
  type Logger,
  routes,
  type StandardSchemaV1,
  validate,
} from "../src/index.ts";
import { send } from "../src/testing.ts";

const { get: declareGet, post: declarePost } = routes();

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

const app = createApp(
  [
    declarePost("/users", { maxBodyBytes: 32 })
      .body(userSchema)
      .handle((c) => new Response(c.body.name)),
    declareGet("/search")
      .query(anything)
      .handle((c) => Response.json(c.query)),
    declareGet("/users/:id").handle(async (c) => {
      await validate(userSchema, c.params);
      return new Response();
    }),
    declareGet("/params/:name")
      .pathParams(userSchema)
      .handle((c) => new Response(c.pathParams.name)),
    declareGet("/missing").handle(() => {
      throw new HttpError(404, { detail: "找不到使用者", extensions: { id: 7, status: 200 } });
    }),
    declareGet("/down").handle(() => {
      throw new HttpError(503, { cause: new Error("secret") });
    }),
  ],
  { logger },
);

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

test("路徑參數經過驗證後放進 c.pathParams", async () => {
  expect(await (await get("/params/ann")).text()).toBe("ann");
});

test("query 的重複名稱是陣列", async () => {
  const response = await get("/search?q=soy&tag=a&tag=b");
  expect(await response.json()).toEqual({ q: "soy", tag: ["a", "b"] });
});

test("header 的名稱是小寫，重複的值以逗號合併", async () => {
  const route = declareGet("/")
    .headers(anything)
    .handle((c) => Response.json([c.headers["x-tenant"], c.headers["x-tag"]]));
  const request = new Request("http://localhost/", {
    headers: [
      ["X-Tenant", "soy"],
      ["X-Tag", "a"],
      ["X-Tag", "b"],
    ],
  });
  expect(await (await createApp([route]).fetch(request)).json()).toEqual(["soy", "a, b"]);
});

const echoCookies = declareGet("/")
  .cookies(anything)
  .handle((c) => Response.json(Object.entries(c.cookies)));

test.each<[string, string, [string, string][]]>([
  [
    "一般的值",
    "a=1; b=2",
    [
      ["a", "1"],
      ["b", "2"],
    ],
  ],
  ["重複的名稱取第一個", "a=1; a=2", [["a", "1"]]],
  ["值可以有等號", "a=b=c==", [["a", "b=c=="]]],
  [
    "去掉引號與空白",
    ' a = "x y" ;b=""',
    [
      ["a", "x y"],
      ["b", ""],
    ],
  ],
  ["單獨一個引號不是成對的引號", 'a="', [["a", '"']]],
  [
    "URL 編碼會解碼，解不開的維持原樣",
    "a=%E8%B1%86;b=100%",
    [
      ["a", "豆"],
      ["b", "100%"],
    ],
  ],
  ["略過沒有等號或沒有名稱的項目", "a; =1;; b=2", [["b", "2"]]],
  ["__proto__ 只是一般的名稱", "__proto__=1", [["__proto__", "1"]]],
])("cookie：%s", async (_name, cookie, expected) => {
  const response = await send(echoCookies, { headers: { cookie } });
  expect(await response.json()).toEqual(expected);
});

test("沒有 cookie 時是空物件，header 與 cookie 不符合 schema 回 422", async () => {
  expect(await (await send(echoCookies)).json()).toEqual([]);
  const byHeader = declareGet("/")
    .headers(userSchema)
    .handle((c) => new Response(c.headers.name));
  const byCookie = declareGet("/")
    .cookies(userSchema)
    .handle((c) => new Response(c.cookies.name));
  expect((await send(byHeader)).status).toBe(422);
  expect((await send(byCookie)).status).toBe(422);
  expect(await (await send(byHeader, { headers: { name: "ann" } })).text()).toBe("ann");
  expect(await (await send(byCookie, { headers: { cookie: "name=ann" } })).text()).toBe("ann");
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

test("HttpError 只接受 4xx、5xx 與附上 location 的轉址", () => {
  expect(() => new HttpError(200)).toThrow(RangeError);
  expect(() => new HttpError(304, { headers: { location: "/" } })).toThrow(RangeError);
  expect(() => new HttpError(302)).toThrow(TypeError);
});

test("guard 可以丟出轉址，不寫錯誤 log", async () => {
  logged.length = 0;
  const requireLogin = () => {
    throw new HttpError(302, { headers: { location: "/login" } });
  };
  const app = createApp(
    [
      declareGet("/")
        .use(requireLogin)
        .handle(() => new Response("不該執行")),
    ],
    { logger },
  );
  const response = await app.fetch(new Request("http://localhost/"));
  expect(response.status).toBe(302);
  expect(response.headers.get("location")).toBe("/login");
  expect(response.headers.has("content-type")).toBe(false);
  expect(await response.text()).toBe("");
  expect(logged).toHaveLength(0);
});

// Only for type checks. This never runs.
export function typeChecks() {
  declarePost("/")
    .body(userSchema)
    // @ts-expect-error the type of body comes from the schema, which has no missing
    .handle((c) => Response.json(c.body.missing));
  const named = <K extends string>(): StandardSchemaV1<{ [name in K]: string }> =>
    anything as never;
  declareGet("/").headers(named<"x-tenant">());
  declareGet("/").headers(named<string>());
  // @ts-expect-error headers arrive in lowercase, so an uppercase name never matches
  declareGet("/").headers(named<"X-Tenant">());
}
