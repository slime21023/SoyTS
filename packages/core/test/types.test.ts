import { expect, test } from "bun:test";
import {
  type Base,
  type Context,
  createApp,
  HttpError,
  reply,
  routes,
  type StandardSchemaV1,
  wrap,
} from "../src/index.ts";

const { get, post, group } = routes();

type User = { id: string };
type Tx = { log: string[] };

async function requireUser(c: { request: Request }) {
  const id = c.request.headers.get("x-user");
  if (id === null) throw new HttpError(401);
  return { user: { id } as User };
}
function loadPost(c: { user: User; params: { post: string } }) {
  return { post: `${c.user.id}:${c.params.post}` };
}
const events: string[] = [];
const transaction = wrap<{ tx: Tx }>(async (_c, next) => {
  const tx: Tx = { log: [] };
  try {
    const response = await next({ tx });
    events.push(`commit ${tx.log.join()}`);
    return response;
  } catch (error) {
    events.push(`rollback ${(error as Error).message}`);
    throw error;
  }
});

const signedIn = routes<Context<Base, [typeof requireUser]>>();

const app = createApp(
  [
    group(
      "/posts",
      [requireUser],
      [
        signedIn
          .get("/:post")
          .use(loadPost)
          .handle((c) => new Response(c.post)),
        signedIn
          .post("/:post")
          .use(loadPost)
          .wrap(transaction)
          .handle((c) => {
            if (c.params.post === "bad") throw new Error("failed");
            c.tx.log.push(c.post);
            return new Response(null, { status: 201 });
          }),
      ],
    ),
  ],
  { logger: { info() {}, warn() {}, error() {} } },
);

const call = (path: string, user?: string, method = "GET") =>
  app.fetch(
    new Request(`http://localhost${path}`, { method, headers: user ? { "x-user": user } : {} }),
  );

test("data from guards is added to c in order, and guards can read parameters", async () => {
  expect(await (await call("/posts/1", "ann")).text()).toBe("ann:1");
  expect((await call("/posts/1")).status).toBe(401);
});

test("a wrap adds data and finishes depending on the result", async () => {
  events.length = 0;
  expect((await call("/posts/1", "ann", "POST")).status).toBe(201);
  expect((await call("/posts/bad", "ann", "POST")).status).toBe(500);
  expect(events).toEqual(["commit ann:1", "rollback failed"]);
});

test("every request has its own c", async () => {
  const bodies = await Promise.all(
    ["a", "b"].map(async (user) => (await call("/posts/1", user)).text()),
  );
  expect(bodies).toEqual(["a:1", "b:1"]);
});

const named = {} as StandardSchemaV1<{ name: string }>;

// Only for type checks. This never runs. Each @ts-expect-error marks code that must not compile.
const schema: StandardSchemaV1<unknown, { name: string }> = {
  "~standard": {
    version: 1,
    vendor: "test",
    validate: (value) => ({ value: value as { name: string } }),
  },
};

const mine = [signedIn.get("/mine").handle((c) => Response.json(c.user.id))];
const nameOnly = (c: { body: { name: string }; tx: Tx }) => new Response(c.body.name);
/** A generic factory that a user might write. */
const parsed =
  <S extends StandardSchemaV1<unknown, unknown>>(_schema: S) =>
  (_c: object) => ({
    body: {} as NonNullable<S["~standard"]["types"]>["output"],
  });

export function typeChecks() {
  get("/:post")
    .use(requireUser)
    .use(loadPost)
    .handle((c) => Response.json([c.post, c.user.id]));
  post("/a")
    .body(schema)
    .query(schema)
    .handle((c) => Response.json([c.body.name, c.query.name]));
  get("/b/:id").handle((c) => Response.json([c.params.id, c.requestId, c.route]));
  group("/c", [requireUser], mine);
  group("/c", [requireUser], { mine: mine[0] as (typeof mine)[number] });
  // With a separate handler, factories can still be called right in the steps.
  post("/d").body(schema).wrap(transaction).handle(nameOnly);
  post("/d").use(parsed(schema)).wrap(transaction).handle(nameOnly);
  // An inline guard doesn't need a type for its parameter and can return nothing.
  signedIn
    .get("/e")
    .use((c) => ({ upper: c.user.id.toUpperCase() }))
    .use(async (c) => {
      if (c.upper === "") throw new HttpError(403);
    })
    .use((c) => (c.upper ? { found: 1 } : undefined))
    .handle((c) => Response.json([c.upper satisfies string, c.found satisfies number]));

  // @ts-expect-error there's no user without requireUser
  get("/d").handle((c) => Response.json(c.user));
  // @ts-expect-error loadPost needs user
  get("/e/:post").use(loadPost);
  // @ts-expect-error the path lacks the parameter that loadPost needs
  signedIn.get("/e/:other").use(loadPost);
  // @ts-expect-error body isn't declared
  post("/f").wrap(transaction).handle(nameOnly);
  // @ts-expect-error no outer group provides the guard it needs
  group("/g", [], mine);
  // @ts-expect-error no outer group provides the guard it needs
  createApp(mine);
  // @ts-expect-error the pattern has no name
  get("/g/:id").handle((c) => Response.json(c.params.name));
  // @ts-expect-error the wrap declares tx, so next needs it
  get("/h").wrap(wrap<{ tx: Tx }>((_c, next) => next()));
  // @ts-expect-error a guard throws to reject a request
  get("/i").use(() => new Response("no"));
  // @ts-expect-error returning a Response only sometimes isn't allowed either
  get("/i").use((c) => (c.route ? { a: 1 } : new Response("no")));
  // @ts-expect-error a guard can return only an object
  get("/i").use(() => false);
  // @ts-expect-error a step can't replace the framework's fields
  get("/i").use(() => ({ params: {} }));
  // @ts-expect-error handle is missing
  createApp([get("/j")]);

  // With a 2xx schema, return reply(). Extra fields are allowed and removed before sending.
  const row = { name: "a", secret: "b" };
  const shared = { 200: named, 404: "Not found" };
  get("/k", { responses: shared }).handle(() => reply(200, row));
  get("/k", { responses: { ...shared, 409: named } }).handle(async () => reply(200, row));
  get("/k", { responses: { 200: named, 202: named, 304: "Not modified" } }).handle((c) => {
    if (c.route) return new Response(null, { status: 304 });
    return c.requestId ? reply(200, row) : reply(202, row);
  });
  get("/k", { responses: { 200: "A CSV file" } }).handle(() => new Response("a,b"));
  // @ts-expect-error with a schema, a handler can't create a Response
  get("/k", { responses: shared }).handle(() => Response.json(row));
  // @ts-expect-error name is missing
  get("/k", { responses: shared }).handle(() => reply(200, { secret: "b" }));
  // @ts-expect-error 201 isn't declared
  get("/k", { responses: shared }).handle(() => reply(201, row));
  // @ts-expect-error responses isn't declared
  get("/k").handle(() => reply(200, row));
}
