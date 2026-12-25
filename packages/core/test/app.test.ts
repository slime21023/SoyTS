import { expect, test } from "bun:test";
import {
  createApp,
  GuardBypassError,
  HttpError,
  type Logger,
  RouteConflictError,
  routes,
  wrap,
} from "../src/index.ts";

const { get, post, on, group } = routes();
const silent: Logger = { info() {}, warn() {}, error() {} };
const call = (app: ReturnType<typeof createApp>, path: string, method = "GET") =>
  app.fetch(new Request(`http://localhost${path}`, { method }));

const app = createApp([
  get("/users/:id").handle((c) => new Response(c.params.id satisfies string)),
  post("/users").handle(() => new Response(null, { status: 201 })),
  get("/files/*path").handle((c) => new Response(c.params.path satisfies string)),
]);

test("matches routes and decodes parameters", async () => {
  expect(await (await call(app, "/users/a%20b")).text()).toBe("a b");
  expect(await (await call(app, "/files/a/b.txt")).text()).toBe("a/b.txt");
});

test("a trailing slash makes a different path", async () => {
  expect((await call(app, "/users/1/")).status).toBe(404);
});

test("an invalid path gets a 400", async () => {
  for (const path of ["//users/1", "/users//1", "/users/%E0%A4%A", "/users/%00"]) {
    expect([path, (await call(app, path)).status]).toEqual([path, 400]);
  }
});

test("an unknown path gets a 404, a wrong method a 405, and OPTIONS a 204", async () => {
  expect((await call(app, "/nothing")).status).toBe(404);
  const notAllowed = await call(app, "/users/1", "DELETE");
  expect(notAllowed.status).toBe(405);
  expect(notAllowed.headers.get("allow")).toBe("GET, HEAD, OPTIONS");
  const options = await call(app, "/users/1", "OPTIONS");
  expect(options.status).toBe(204);
  expect(options.headers.get("allow")).toBe("GET, HEAD, OPTIONS");
});

test("HEAD uses the GET route without a body", async () => {
  const response = await call(app, "/users/1", "HEAD");
  expect(response.status).toBe(200);
  expect(response.body).toBeNull();
});

test("mistakes in routes throw when the app is created", () => {
  const ok = () => new Response();
  expect(() => createApp([get("/a/:x").handle(ok), get("/a/:y").handle(ok)])).toThrow(
    RouteConflictError,
  );
  for (const path of ["a", "/a//b", "/**:rest", "/*rest/a", "/:a/:a"]) {
    expect(() => createApp([get(path).handle(ok)])).toThrow(SyntaxError);
  }
  expect(() => createApp([on("HEAD")("/").handle(ok)])).toThrow(SyntaxError);
});

test("an encoded path can't avoid a static route and its guard", async () => {
  const deny = () => {
    throw new HttpError(401);
  };
  const guarded = createApp([
    group("/admin", [deny], [get("/").handle(() => new Response("secret"))]),
    get("/:page", { bypasses: ["/admin"] }).handle((c) => new Response(`page=${c.params.page}`)),
  ]);
  expect((await call(guarded, "/%61dmin")).status).toBe(401);
  expect((await call(guarded, "/about")).status).toBe(200);
});

test("a 404 or 405 under a protected prefix goes through the guard first", async () => {
  const requireToken = (c: { request: Request }) => {
    if (!c.request.headers.has("x-token")) throw new HttpError(401);
  };
  const guarded = createApp([
    group("/admin", [requireToken], [get("/users").handle(() => new Response("x"))]),
  ]);
  for (const [path, method] of [
    ["/admin/nothing", "GET"],
    ["/admin/users", "DELETE"],
    ["/admin", "GET"],
  ] as const) {
    expect([path, (await call(guarded, path, method)).status]).toEqual([path, 401]);
  }
  expect((await call(guarded, "/elsewhere")).status).toBe(404);
});

test("creating the app throws if a route elsewhere can answer under a protected prefix", () => {
  const requireUser = () => {};
  const ok = () => new Response();
  const admin = group("/admin", [requireUser], [get("/users").handle(ok)]);
  const bypassing = (path: string) => get(path, { bypasses: ["/admin"] }).handle(ok);

  expect(() => createApp([admin, get("/:page").handle(ok)])).toThrow(GuardBypassError);
  expect(() => createApp([admin, bypassing("/admin/login")])).not.toThrow();
  // Listing an exception that isn't needed is also an error.
  expect(() => createApp([admin, bypassing("/public")])).toThrow(GuardBypassError);
});

test("an unhandled error gets a 500, and only the log has details", async () => {
  const logged: string[] = [];
  const logger: Logger = { ...silent, error: (message) => void logged.push(message) };
  const failing = createApp(
    [
      get("/").handle(() => {
        throw new Error("secret");
      }),
    ],
    { logger },
  );
  const response = await call(failing, "/");
  expect(response.status).toBe(500);
  expect(await response.text()).not.toContain("secret");
  expect(logged).toHaveLength(1);
});

test("a handler that doesn't return a Response gets a 500", async () => {
  const broken = createApp([get("/").handle((() => "text") as unknown as () => Response)], {
    logger: silent,
  });
  expect((await call(broken, "/")).status).toBe(500);
});

test("steps run from the outer group inward and then the route's own", async () => {
  const calls: string[] = [];
  const trace = (name: string) =>
    wrap(async (_c, next) => {
      calls.push(`${name}:in`);
      const response = await next();
      calls.push(`${name}:out`);
      return response;
    });
  const nested = createApp([
    group(
      "/",
      [trace("site")],
      [
        group(
          "/a",
          [trace("group")],
          [
            get("/")
              .wrap(trace("route"))
              .handle(() => {
                calls.push("handler");
                return new Response();
              }),
          ],
        ),
      ],
    ),
  ]);
  await call(nested, "/a");
  expect(calls).toEqual([
    "site:in",
    "group:in",
    "route:in",
    "handler",
    "route:out",
    "group:out",
    "site:out",
  ]);
});

test("a guard that returns something else doesn't let the request through", async () => {
  const answers: Record<string, () => unknown> = {
    false: () => false,
    null: () => null,
    response: () => new Response("no"),
    error: () => new Error("no"),
    list: () => [1],
    reserved: () => ({ request: 1 }),
  };
  for (const [name, guard] of Object.entries(answers)) {
    const guarded = createApp(
      [
        get("/")
          .use(guard as () => void)
          .handle(() => new Response("secret")),
      ],
      {
        logger: silent,
      },
    );
    expect([name, (await call(guarded, "/")).status]).toEqual([name, 500]);
  }
});

test("a wrap can catch later errors, and next can be called only once", async () => {
  class Conflict extends Error {}
  const events: string[] = [];
  const mapErrors = wrap(async (_c, next) => {
    try {
      return await next();
    } catch (error) {
      if (error instanceof Conflict) return new Response("conflict", { status: 409 });
      throw error;
    }
  });
  const twice = wrap(async (_c, next) => {
    await next();
    return await next();
  });
  const wrapped = createApp(
    [
      get("/conflict")
        .wrap(mapErrors)
        .handle(() => {
          throw new Conflict();
        }),
      get("/twice")
        .wrap(twice)
        .handle(() => {
          events.push("handler");
          return new Response();
        }),
    ],
    { logger: silent },
  );
  expect((await call(wrapped, "/conflict")).status).toBe(409);
  expect((await call(wrapped, "/twice")).status).toBe(500);
  expect(events).toEqual(["handler"]);
});

test("unfinished declarations can be shared without affecting each other", async () => {
  const calls: string[] = [];
  const base = get("/a").use(() => void calls.push("shared"));
  const app = createApp({
    one: base.use(() => void calls.push("one")).handle(() => new Response()),
    // Use the same object again under another prefix.
    other: group("/b", [], { two: base.handle(() => new Response()) }),
  });
  await call(app, "/b/a");
  expect(calls).toEqual(["shared"]);
  await call(app, "/a");
  expect(calls).toEqual(["shared", "shared", "one"]);
});

test("a prefix can't be declared twice", () => {
  expect(() => createApp([group("/a", [], []), group("/a", [], [])])).toThrow(SyntaxError);
});
