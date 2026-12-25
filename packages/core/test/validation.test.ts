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
        : { issues: [{ message: "name must be a string", path: [{ key: "name" }] }] },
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
      throw new HttpError(404, { detail: "User not found", extensions: { id: 7, status: 200 } });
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

test("a valid body goes to the handler", async () => {
  const response = await post('{"name":"ann"}', "application/merge-patch+json; charset=utf-8");
  expect(await response.text()).toBe("ann");
});

test.each([
  ["a Content-Type that isn't JSON", "{}", "text/plain", 415],
  ["malformed JSON", "{", "application/json", 400],
  ["a body that's too large", JSON.stringify({ name: "a".repeat(40) }), "application/json", 413],
])("%s", async (_name, body, contentType, status) => {
  const response = await post(body, contentType);
  expect(response.status).toBe(status);
  expect(response.headers.get("content-type")).toBe("application/problem+json");
});

test("a body without Content-Length has the same size limit", async () => {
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

test("data that doesn't match the schema gets a 422 that lists the fields", async () => {
  const response = await post("{}");
  expect(response.status).toBe(422);
  expect(await response.json()).toMatchObject({
    errors: [{ path: ["name"], message: "name must be a string" }],
  });
  expect((await get("/users/1")).status).toBe(422);
});

test("validated path parameters go in c.pathParams", async () => {
  expect(await (await get("/params/ann")).text()).toBe("ann");
});

test("a repeated name in a query is an array", async () => {
  const response = await get("/search?q=soy&tag=a&tag=b");
  expect(await response.json()).toEqual({ q: "soy", tag: ["a", "b"] });
});

test("header names are lowercase, and repeated values are joined with commas", async () => {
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
    "ordinary values",
    "a=1; b=2",
    [
      ["a", "1"],
      ["b", "2"],
    ],
  ],
  ["the first of a repeated name counts", "a=1; a=2", [["a", "1"]]],
  ["a value can contain equals signs", "a=b=c==", [["a", "b=c=="]]],
  [
    "quotes and spaces are removed",
    ' a = "x y" ;b=""',
    [
      ["a", "x y"],
      ["b", ""],
    ],
  ],
  ["a single quote mark isn't a pair", 'a="', [["a", '"']]],
  [
    "URL encoding is decoded, and invalid encoding stays as it is",
    "a=%E8%B1%86;b=100%",
    [
      ["a", "豆"],
      ["b", "100%"],
    ],
  ],
  ["items without an equals sign or name are skipped", "a; =1;; b=2", [["b", "2"]]],
  ["__proto__ is an ordinary name", "__proto__=1", [["__proto__", "1"]]],
])("cookies: %s", async (_name, cookie, expected) => {
  const response = await send(echoCookies, { headers: { cookie } });
  expect(await response.json()).toEqual(expected);
});

test("no cookies give an empty object, and invalid headers or cookies get a 422", async () => {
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

test("an HttpError becomes problem+json, and extensions can't replace the standard fields", async () => {
  logged.length = 0;
  const response = await get("/missing");
  expect(await response.json()).toEqual({
    type: "about:blank",
    title: "Not Found",
    status: 404,
    detail: "User not found",
    id: 7,
  });
  expect(logged).toHaveLength(0);
});

test("a 5xx is logged, and its cause isn't sent to the client", async () => {
  logged.length = 0;
  const response = await get("/down");
  expect(response.status).toBe(503);
  expect(await response.text()).not.toContain("secret");
  expect(logged).toHaveLength(1);
});

test("HttpError accepts only 4xx, 5xx, and redirects with a location", () => {
  expect(() => new HttpError(200)).toThrow(RangeError);
  expect(() => new HttpError(304, { headers: { location: "/" } })).toThrow(RangeError);
  expect(() => new HttpError(302)).toThrow(TypeError);
});

test("a guard can throw a redirect without an error entry", async () => {
  logged.length = 0;
  const requireLogin = () => {
    throw new HttpError(302, { headers: { location: "/login" } });
  };
  const app = createApp(
    [
      declareGet("/")
        .use(requireLogin)
        .handle(() => new Response("must not run")),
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
