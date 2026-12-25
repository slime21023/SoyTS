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

test("比對路由並解碼參數", async () => {
  expect(await (await call(app, "/users/a%20b")).text()).toBe("a b");
  expect(await (await call(app, "/files/a/b.txt")).text()).toBe("a/b.txt");
});

test("結尾斜線是不同的路徑", async () => {
  expect((await call(app, "/users/1/")).status).toBe(404);
});

test("不合法的路徑寫法回 400", async () => {
  for (const path of ["//users/1", "/users//1", "/users/%E0%A4%A", "/users/%00"]) {
    expect([path, (await call(app, path)).status]).toEqual([path, 400]);
  }
});

test("找不到路徑回 404，方法不符回 405，OPTIONS 回 204", async () => {
  expect((await call(app, "/nothing")).status).toBe(404);
  const notAllowed = await call(app, "/users/1", "DELETE");
  expect(notAllowed.status).toBe(405);
  expect(notAllowed.headers.get("allow")).toBe("GET, HEAD, OPTIONS");
  const options = await call(app, "/users/1", "OPTIONS");
  expect(options.status).toBe(204);
  expect(options.headers.get("allow")).toBe("GET, HEAD, OPTIONS");
});

test("HEAD 沿用 GET 路由但沒有 body", async () => {
  const response = await call(app, "/users/1", "HEAD");
  expect(response.status).toBe(200);
  expect(response.body).toBeNull();
});

test("路由寫法的錯誤在建立 app 時丟出", () => {
  const ok = () => new Response();
  expect(() => createApp([get("/a/:x").handle(ok), get("/a/:y").handle(ok)])).toThrow(
    RouteConflictError,
  );
  for (const path of ["a", "/a//b", "/**:rest", "/*rest/a", "/:a/:a"]) {
    expect(() => createApp([get(path).handle(ok)])).toThrow(SyntaxError);
  }
  expect(() => createApp([on("HEAD")("/").handle(ok)])).toThrow(SyntaxError);
});

test("編碼過的路徑不能避開靜態路由和它的 guard", async () => {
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

test("受保護前綴底下的 404 與 405 也先經過 guard", async () => {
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

test("別處的路由能回應受保護的前綴時，建立 app 就報錯", () => {
  const requireUser = () => {};
  const ok = () => new Response();
  const admin = group("/admin", [requireUser], [get("/users").handle(ok)]);
  const bypassing = (path: string) => get(path, { bypasses: ["/admin"] }).handle(ok);

  expect(() => createApp([admin, get("/:page").handle(ok)])).toThrow(GuardBypassError);
  expect(() => createApp([admin, bypassing("/admin/login")])).not.toThrow();
  // Listing an exception that isn't needed is also an error.
  expect(() => createApp([admin, bypassing("/public")])).toThrow(GuardBypassError);
});

test("未處理的錯誤回 500，細節只寫進 log", async () => {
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

test("handler 沒有回傳 Response 時回 500", async () => {
  const broken = createApp([get("/").handle((() => "text") as unknown as () => Response)], {
    logger: silent,
  });
  expect((await call(broken, "/")).status).toBe(500);
});

test("步驟依 group 由外往內執行，包含路由自己的", async () => {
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

test("guard 回傳其他東西時不放行", async () => {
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

test("wrap 能接住後面的錯誤，next 只能呼叫一次", async () => {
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

test("宣告寫到一半可以共用，彼此不影響", async () => {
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

test("同一個前綴不能宣告兩次", () => {
  expect(() => createApp([group("/a", [], []), group("/a", [], [])])).toThrow(SyntaxError);
});
