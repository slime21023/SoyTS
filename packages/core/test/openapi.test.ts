import { expect, test } from "bun:test";
import {
  type Base,
  createApp,
  describeSecurity,
  events,
  type Item,
  reply,
  routes,
  type SecuritySchemes,
  type StandardSchemaV1,
} from "../src/index.ts";
import { openapi } from "../src/openapi.ts";

const { get, post, on, group } = routes();
const info = { title: "test", version: "1" };
const problem = { $ref: "#/components/schemas/Problem" };

/** A schema with built-in conversion to JSON Schema. It doesn't validate. */
function schema(output: object, input: object = output): StandardSchemaV1 {
  const standard = {
    version: 1 as const,
    vendor: "test",
    validate: (value: unknown) => ({ value }),
    jsonSchema: { input: () => input, output: () => output },
  };
  return { "~standard": standard };
}
const object = (properties: Record<string, object>, extra: object = {}) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  ...extra,
});
const string = { type: "string" };

// biome-ignore lint/suspicious/noExplicitAny: the tests read nested JSON directly
const generate = (...items: Item<Base>[]): any => openapi(createApp(items), { info });
const handler = () => new Response();
const jsonOf = (response: { content: Record<string, { schema: unknown }> }) =>
  response.content["application/json"]?.schema;
const problemOf = (response: { content: Record<string, { schema: unknown }> }) =>
  response.content["application/problem+json"]?.schema;

test("路徑含外層前綴，請求用 input 格式，回應用 output 格式", () => {
  const body = schema(object({ made: string }), object({ sent: string }));
  const page = { type: "object", properties: { page: { type: "integer" }, q: string } };
  const document = generate(
    group(
      "/teams/:team",
      [],
      [
        post("/items/:id", { responses: { 201: body } })
          .pathParams(schema(object({ id: { type: "integer" } })))
          .query(schema({ ...page, required: ["q"] }))
          .body(body)
          .handle(() => reply(201, {})),
      ],
    ),
  );
  expect(document.openapi).toBe("3.1.1");
  expect(Object.keys(document.paths)).toEqual(["/teams/{team}/items/{id}"]);
  const { parameters, requestBody, responses } = document.paths["/teams/{team}/items/{id}"].post;
  expect(parameters).toEqual([
    { name: "team", in: "path", required: true, schema: string },
    { name: "id", in: "path", required: true, schema: { type: "integer" } },
    { name: "page", in: "query", required: false, schema: { type: "integer" } },
    { name: "q", in: "query", required: true, schema: string },
  ]);
  expect(requestBody.content["application/json"].schema).toEqual(object({ sent: string }));
  expect(responses[201].description).toBe("Created");
  expect(jsonOf(responses[201])).toEqual(object({ made: string }));
});

test("header 與 cookie 列為參數，並自動列出 422", () => {
  const tenant = { type: "string", minLength: 1 };
  const { parameters, responses } = generate(
    get("/")
      .headers(
        schema({ ...object({ "x-tenant": tenant, "x-trace": string }), required: ["x-tenant"] }),
      )
      .cookies(schema(object({ theme: string })))
      .handle(handler),
  ).paths["/"].get;
  expect(parameters).toEqual([
    { name: "x-tenant", in: "header", required: true, schema: tenant },
    { name: "x-trace", in: "header", required: false, schema: string },
    { name: "theme", in: "cookie", required: true, schema: string },
  ]);
  expect(Object.keys(responses)).toEqual(["422", "default"]);
  for (const route of [
    get("/").headers(schema(object({}))),
    get("/").cookies(schema(object({}))),
  ]) {
    expect(generate(route.handle(handler)).paths["/"].get.responses).toHaveProperty("422");
  }
});

test("框架的錯誤自動列出，沒有驗證的路由只有 default", () => {
  const document = generate(
    get("/plain").handle(handler),
    post("/checked")
      .body(schema(object({})))
      .handle(handler),
  );
  expect(Object.keys(document.paths["/plain"].get.responses)).toEqual(["default"]);
  const { responses } = document.paths["/checked"].post;
  expect(Object.keys(responses)).toEqual(["400", "413", "415", "422", "default"]);
  expect(problemOf(responses[422])).toEqual({ $ref: "#/components/schemas/ValidationProblem" });
  expect(document.components.schemas.ValidationProblem.required).toContain("errors");
});

test("form 有檔案時只列 multipart/form-data，自動列出的錯誤和 body 相同", () => {
  const file = object({ file: { type: "string", format: "binary" } });
  const { requestBody, responses } = generate(post("/").form(schema(file)).handle(handler)).paths[
    "/"
  ].post;
  expect(requestBody).toEqual({
    required: true,
    content: { "multipart/form-data": { schema: file } },
  });
  expect(Object.keys(responses)).toEqual(["400", "413", "415", "422", "default"]);
});

test("form 沒有檔案時也列出 urlencoded，用 $ref 引用的檔案也認得出來", () => {
  const typesOf = (form: object) =>
    Object.keys(
      generate(post("/").form(schema(form)).handle(handler)).paths["/"].post.requestBody.content,
    );
  const both = ["multipart/form-data", "application/x-www-form-urlencoded"];
  expect(typesOf(object({ item: string }))).toEqual(both);
  // Recursive definitions have to end.
  const node = object({ next: { $ref: "#/$defs/Node" } });
  expect(typesOf({ ...object({ node: { $ref: "#/$defs/Node" } }), $defs: { Node: node } })).toEqual(
    both,
  );
  const files = { type: "array", items: { $ref: "#/$defs/Upload" } };
  const Upload = { type: "string", format: "binary" };
  expect(typesOf({ ...object({ files }), $defs: { Upload } })).toEqual(["multipart/form-data"]);
});

test("stream 列出每一種 Content-Type，沒有 schema 就不會有 422", () => {
  const { requestBody, responses } = generate(
    post("/").stream("application/pdf", "image/*").handle(handler),
  ).paths["/"].post;
  const binary = { schema: { type: "string", format: "binary" } };
  expect(requestBody).toEqual({
    required: true,
    content: { "application/pdf": binary, "image/*": binary },
  });
  expect(Object.keys(responses)).toEqual(["400", "413", "415", "default"]);
});

test("宣告的錯誤：字串是說明，schema 是 problem+json 的額外欄位", () => {
  const conflict = object(
    { left: { type: "integer" } },
    { description: "庫存不足", additionalProperties: false },
  );
  const { responses } = generate(
    post("/", {
      responses: { 204: "已處理", 404: "找不到", 409: schema(conflict), 422: "欄位錯誤" },
    })
      .body(schema(object({})))
      .handle(handler),
  ).paths["/"].post;
  expect(responses[204]).toEqual({ description: "已處理" });
  expect(responses[404].description).toBe("找不到");
  expect(problemOf(responses[404])).toEqual(problem);
  expect(responses[409].description).toBe("庫存不足");
  expect(problemOf(responses[409])).toMatchObject({
    properties: { status: { type: "integer" }, left: { type: "integer" } },
    required: ["type", "title", "status", "left"],
    additionalProperties: false,
  });
  // Changes only the description and keeps the framework's more specific format.
  expect(responses[422].description).toBe("欄位錯誤");
  expect(problemOf(responses[422])).toEqual({ $ref: "#/components/schemas/ValidationProblem" });
});

test("宣告的錯誤與框架的錯誤狀態碼相同時並列，union 的每一種都含標準欄位", () => {
  const either = schema({
    anyOf: [object({ a: string }), { $ref: "#/$defs/B" }],
    $defs: { B: object({ b: string }) },
  });
  const { responses } = generate(
    post("/", { responses: { 400: schema(object({ hint: string })), 409: either } })
      .body(schema(object({})))
      .handle(handler),
  ).paths["/"].post;
  expect(problemOf(responses[400])).toMatchObject({
    anyOf: [problem, { required: ["type", "title", "status", "hint"] }],
  });
  expect(problemOf(responses[409])).toMatchObject({
    anyOf: [
      { required: ["type", "title", "status", "a"] },
      { required: ["type", "title", "status", "b"] },
    ],
  });
});

test("$defs 搬到 components：相同的共用，同名不同內容的分開，遞迴會結束", () => {
  const uses = (Item: object) =>
    schema({ ...object({ item: { $ref: "#/$defs/Item" } }), $defs: { Item } });
  const tree = schema(object({ children: { type: "array", items: { $ref: "#" } } }));
  const node = object({ next: { $ref: "#/$defs/Item" } });
  const document = generate(
    get("/a", { responses: { 200: uses(object({ a: string })) } }).handle(() => reply(200, {})),
    get("/b", { responses: { 200: uses(object({ a: string })) } }).handle(() => reply(200, {})),
    get("/c", { responses: { 200: uses(node) } }).handle(() => reply(200, {})),
    get("/d", { responses: { 200: tree } }).handle(() => reply(200, {})),
  );
  const refOf = (path: string) =>
    (jsonOf(document.paths[path].get.responses[200]) as { properties: { item: unknown } })
      .properties.item;
  expect(refOf("/a")).toEqual({ $ref: "#/components/schemas/Item" });
  expect(refOf("/b")).toEqual(refOf("/a"));
  expect(refOf("/c")).toEqual({ $ref: "#/components/schemas/Item_2" });
  const { schemas } = document.components;
  expect(schemas.Item_2.properties.next).toEqual({ $ref: "#/components/schemas/Item_2" });
  expect(schemas.Schema.properties.children.items).toEqual({ $ref: "#/components/schemas/Schema" });
  expect(JSON.stringify(document)).not.toContain("$defs");
});

test("hidden 的路由不列入，也不檢查能不能表達", () => {
  const document = generate(
    get("/files/*path", { hidden: true }).handle(handler),
    get("/a").handle(handler),
  );
  expect(Object.keys(document.paths)).toEqual(["/a"]);
});

const bearer = { type: "http", scheme: "bearer" } as const;
const session = { type: "apiKey", in: "cookie", name: "sid" } as const;
const key = { type: "apiKey", in: "header", name: "x-key" } as const;
const guarded = (schemes: SecuritySchemes) => describeSecurity(() => {}, schemes);

test("登入方式取自路由經過的 guard，沒有經過的路由是公開的", () => {
  const user = guarded({ bearer, session });
  const document = generate(
    get("/login").handle(handler),
    group(
      "/me",
      [user],
      [
        get("/").use(user).handle(handler),
        get("/keys", { responses: { 401: "請先登入" } })
          .use(guarded({ key }))
          .handle(handler),
      ],
    ),
    get("/me/help", { bypasses: ["/me"] }).handle(handler),
  );
  expect(document.components.securitySchemes).toEqual({ bearer, session, key });
  for (const path of ["/login", "/me/help"]) {
    expect(document.paths[path].get.security).toBeUndefined();
    expect(document.paths[path].get.responses[401]).toBeUndefined();
  }
  // Any scheme of one guard is enough, but every guard has to be satisfied.
  const me = document.paths["/me"].get;
  expect(me.security).toEqual([{ bearer: [] }, { session: [] }]);
  expect(me.responses[401].description).toBe("Unauthorized");
  const keys = document.paths["/me/keys"].get;
  expect(keys.security).toEqual([
    { bearer: [], key: [] },
    { session: [], key: [] },
  ]);
  expect(keys.responses[401].description).toBe("請先登入");
});

test("沒有標明登入方式時，文件不含 securitySchemes", () => {
  expect(generate(get("/").handle(handler)).components).not.toHaveProperty("securitySchemes");
});

test("登入方式的名稱不合法或沒有內容時，標明當下就報錯", () => {
  expect(() => guarded({ 登入: bearer })).toThrow("登入");
  expect(() => guarded({})).toThrow("至少");
});

const plain: StandardSchemaV1 = {
  "~standard": { version: 1, vendor: "plain", validate: (value) => ({ value }) },
};
test.each<[string, Item<Base>[], RegExp]>([
  ["* 參數", [get("/files/*path").handle(handler)], /GET \/files\/\*path .*hidden/],
  ["不支援的方法", [on("PURGE")("/").handle(handler)], /PURGE \/ /],
  [
    "只有參數名稱不同的路徑",
    [get("/u/:id").handle(handler), post("/u/:name").handle(handler)],
    /POST \/u\/:name .*\/u\/\{id\}/,
  ],
  ["沒有內建轉換", [post("/").body(plain).handle(handler)], /plain.*convert/],
  ["query 不是物件", [get("/").query(schema(string)).handle(handler)], /query/],
  ["cookies 不是物件", [get("/").cookies(schema(string)).handle(handler)], /cookies/],
  [
    "header 的名稱有大寫",
    [
      get("/")
        .headers(schema(object({ "X-Tenant": string })))
        .handle(handler),
    ],
    /小寫.*X-Tenant/,
  ],
  [
    "OpenAPI 會忽略的 header",
    [
      get("/")
        .headers(schema(object({ authorization: string })))
        .handle(handler),
    ],
    /authorization.*describeSecurity/,
  ],
  ["錯誤不是物件", [get("/", { responses: { 404: schema(string) } }).handle(handler)], /物件/],
  [
    "204 有 body",
    [get("/", { responses: { 204: schema(string) } }).handle(() => reply(204, ""))],
    /204/,
  ],
  [
    "同名但內容不同的登入方式",
    [
      get("/a")
        .use(guarded({ login: bearer }))
        .handle(handler),
      get("/b")
        .use(guarded({ login: key }))
        .handle(handler),
    ],
    /GET \/b .*login/,
  ],
  ["狀態碼不合法", [get("/", { responses: { 99: "x" } }).handle(handler)], /99/],
])("%s 無法表達就報錯並指出路由", (_name, items, message) => {
  expect(() => generate(...items)).toThrow(message);
});

test("convert 取代內建的轉換", () => {
  const app = createApp([post("/").body(plain).handle(handler)]);
  const directions: string[] = [];
  openapi(app, {
    info,
    convert: (_schema, direction) => {
      directions.push(direction);
      return object({});
    },
  });
  expect(directions).toEqual(["input"]);
});

test("SSE 列出 text/event-stream 與每種事件的格式", () => {
  const stream = events({ joined: schema(object({ name: string })), left: schema(string) });
  const { responses } = generate(
    get("/a", { responses: { 200: stream } }).handle((c) =>
      stream.respond(c, async function* () {}),
    ),
  ).paths["/a"].get;
  expect(responses[200]).toEqual({
    description: "事件串流：joined、left",
    content: {
      "text/event-stream": {
        schema: string,
        "x-events": { joined: object({ name: string }), left: string },
      },
    },
  });
});
