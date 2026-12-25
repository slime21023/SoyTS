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

test("paths include outer prefixes, requests use the input format, and responses the output format", () => {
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

test("headers and cookies are parameters, and a 422 is listed automatically", () => {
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

test("framework errors are listed automatically, and a route without validation has only default", () => {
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

test("a form with files lists only multipart/form-data, with the same automatic errors as body", () => {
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

test("a form without files also lists urlencoded, and files behind a $ref are recognized", () => {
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

test("stream lists every Content-Type and has no 422 without a schema", () => {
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

test("declared errors: a string is a description, and a schema has the extra fields of problem+json", () => {
  const conflict = object(
    { left: { type: "integer" } },
    { description: "Out of stock", additionalProperties: false },
  );
  const { responses } = generate(
    post("/", {
      responses: { 204: "Done", 404: "Not found", 409: schema(conflict), 422: "Invalid fields" },
    })
      .body(schema(object({})))
      .handle(handler),
  ).paths["/"].post;
  expect(responses[204]).toEqual({ description: "Done" });
  expect(responses[404].description).toBe("Not found");
  expect(problemOf(responses[404])).toEqual(problem);
  expect(responses[409].description).toBe("Out of stock");
  expect(problemOf(responses[409])).toMatchObject({
    properties: { status: { type: "integer" }, left: { type: "integer" } },
    required: ["type", "title", "status", "left"],
    additionalProperties: false,
  });
  // Changes only the description and keeps the framework's more specific format.
  expect(responses[422].description).toBe("Invalid fields");
  expect(problemOf(responses[422])).toEqual({ $ref: "#/components/schemas/ValidationProblem" });
});

test("a declared error is listed next to the framework's for the same status, and every member of a union has the standard fields", () => {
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

test("$defs move to components: equal ones are shared, different ones with the same name are kept apart, and recursion ends", () => {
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

test("hidden routes are left out and not checked", () => {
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

test("security schemes come from the guards of a route, and a route without them is public", () => {
  const user = guarded({ bearer, session });
  const document = generate(
    get("/login").handle(handler),
    group(
      "/me",
      [user],
      [
        get("/").use(user).handle(handler),
        get("/keys", { responses: { 401: "Sign in first" } })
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
  expect(keys.responses[401].description).toBe("Sign in first");
});

test("without described security, the document has no securitySchemes", () => {
  expect(generate(get("/").handle(handler)).components).not.toHaveProperty("securitySchemes");
});

test("an invalid scheme name or no scheme throws at once", () => {
  expect(() => guarded({ 登入: bearer })).toThrow("登入");
  expect(() => guarded({})).toThrow("at least one");
});

const plain: StandardSchemaV1 = {
  "~standard": { version: 1, vendor: "plain", validate: (value) => ({ value }) },
};
test.each<[string, Item<Base>[], RegExp]>([
  ["a * parameter", [get("/files/*path").handle(handler)], /GET \/files\/\*path .*hidden/],
  ["an unsupported method", [on("PURGE")("/").handle(handler)], /PURGE \/ /],
  [
    "paths that differ only in parameter names",
    [get("/u/:id").handle(handler), post("/u/:name").handle(handler)],
    /POST \/u\/:name .*\/u\/\{id\}/,
  ],
  ["no built-in conversion", [post("/").body(plain).handle(handler)], /plain.*convert/],
  ["a query that isn't an object", [get("/").query(schema(string)).handle(handler)], /query/],
  ["cookies that aren't an object", [get("/").cookies(schema(string)).handle(handler)], /cookies/],
  [
    "an uppercase header name",
    [
      get("/")
        .headers(schema(object({ "X-Tenant": string })))
        .handle(handler),
    ],
    /lowercase.*X-Tenant/,
  ],
  [
    "a header that OpenAPI ignores",
    [
      get("/")
        .headers(schema(object({ authorization: string })))
        .handle(handler),
    ],
    /authorization.*describeSecurity/,
  ],
  [
    "an error that isn't an object",
    [get("/", { responses: { 404: schema(string) } }).handle(handler)],
    /must be an object/,
  ],
  [
    "a 204 with a body",
    [get("/", { responses: { 204: schema(string) } }).handle(() => reply(204, ""))],
    /204/,
  ],
  [
    "different security schemes with the same name",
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
  ["an invalid status code", [get("/", { responses: { 99: "x" } }).handle(handler)], /99/],
])("an error names the route: %s", (_name, items, message) => {
  expect(() => generate(...items)).toThrow(message);
});

test("convert replaces the built-in conversion", () => {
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

test("SSE lists text/event-stream and the format of every event", () => {
  const stream = events({ joined: schema(object({ name: string })), left: schema(string) });
  const { responses } = generate(
    get("/a", { responses: { 200: stream } }).handle((c) =>
      stream.respond(c, async function* () {}),
    ),
  ).paths["/a"].get;
  expect(responses[200]).toEqual({
    description: "Event stream: joined, left",
    content: {
      "text/event-stream": {
        schema: string,
        "x-events": { joined: object({ name: string }), left: string },
      },
    },
  });
});
