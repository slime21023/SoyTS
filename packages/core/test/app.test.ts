import { expect, test } from "bun:test";
import {
  createApp,
  GuardBypassError,
  HttpError,
  type Logger,
  RouteConflictError,
  wrap,
} from "../src/index.ts";

const silent: Logger = { info() {}, warn() {}, error() {} };
const call = (app: ReturnType<typeof createApp>, path: string, method = "GET") =>
  app.fetch(new Request(`http://localhost${path}`, { method }));

const app = createApp((s) => {
  s.get("/users/:id", (c) => new Response(c.params.id satisfies string));
  s.post("/users", () => new Response(null, { status: 201 }));
  s.get("/files/*path", (c) => new Response(c.params.path satisfies string));
});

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
  expect(() =>
    createApp((s) => {
      s.get("/a/:x", ok);
      s.get("/a/:y", ok);
    }),
  ).toThrow(RouteConflictError);
  for (const path of ["a", "/a//b", "/**:rest", "/*rest/a", "/:a/:a"]) {
    expect(() => createApp((s) => s.get(path, ok))).toThrow(SyntaxError);
  }
  expect(() => createApp((s) => s.on("HEAD")("/", ok))).toThrow(SyntaxError);
});

test("編碼過的路徑不能避開靜態路由和它的 guard", async () => {
  const deny = () => {
    throw new HttpError(401);
  };
  const guarded = createApp((s) => {
    s.scope("/admin", [deny], (admin) => admin.get("/", () => new Response("secret")));
    s.get("/:page", (c) => new Response(`page=${c.params.page}`), { bypasses: ["/admin"] });
  });
  expect((await call(guarded, "/%61dmin")).status).toBe(401);
  expect((await call(guarded, "/about")).status).toBe(200);
});

test("受保護前綴底下的 404 與 405 也先經過 guard", async () => {
  const requireToken = (c: { request: Request }) => {
    if (!c.request.headers.has("x-token")) throw new HttpError(401);
  };
  const guarded = createApp((s) => {
    s.scope("/admin", [requireToken], (admin) => admin.get("/users", () => new Response("x")));
  });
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
  const protect = (s: Parameters<Parameters<typeof createApp>[0]>[0]) =>
    s.scope("/admin", [requireUser], (admin) => admin.get("/users", ok));

  expect(() =>
    createApp((s) => {
      protect(s);
      s.get("/:page", ok);
    }),
  ).toThrow(GuardBypassError);
  expect(() =>
    createApp((s) => {
      protect(s);
      s.get("/admin/login", ok, { bypasses: ["/admin"] });
    }),
  ).not.toThrow();
  // 多標了不需要的例外也是錯誤。
  expect(() =>
    createApp((s) => {
      protect(s);
      s.get("/public", ok, { bypasses: ["/admin"] });
    }),
  ).toThrow(GuardBypassError);
});

test("未處理的錯誤回 500，細節只寫進 log", async () => {
  const logged: string[] = [];
  const logger: Logger = { ...silent, error: (message) => void logged.push(message) };
  const failing = createApp(
    (s) =>
      s.get("/", () => {
        throw new Error("secret");
      }),
    { logger },
  );
  const response = await call(failing, "/");
  expect(response.status).toBe(500);
  expect(await response.text()).not.toContain("secret");
  expect(logged).toHaveLength(1);
});

test("handler 沒有回傳 Response 時回 500", async () => {
  const broken = createApp((s) => s.get("/", (() => "text") as unknown as () => Response), {
    logger: silent,
  });
  expect((await call(broken, "/")).status).toBe(500);
});

test("步驟依 scope 由外往內執行，包含路由自己的", async () => {
  const calls: string[] = [];
  const trace = (name: string) =>
    wrap(async (_c, next) => {
      calls.push(`${name}:in`);
      const response = await next();
      calls.push(`${name}:out`);
      return response;
    });
  const nested = createApp((s) => {
    s.scope("/", [trace("site")], (site) => {
      site.scope("/a", [trace("scope")], (a) => {
        a.get("/", [trace("route")], () => {
          calls.push("handler");
          return new Response();
        });
      });
    });
  });
  await call(nested, "/a");
  expect(calls).toEqual([
    "site:in",
    "scope:in",
    "route:in",
    "handler",
    "route:out",
    "scope:out",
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
      (s) => s.get("/", [guard as () => void], () => new Response("secret")),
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
    (s) => {
      s.get("/conflict", [mapErrors], () => {
        throw new Conflict();
      });
      s.get("/twice", [twice], () => {
        events.push("handler");
        return new Response();
      });
    },
    { logger: silent },
  );
  expect((await call(wrapped, "/conflict")).status).toBe(409);
  expect((await call(wrapped, "/twice")).status).toBe(500);
  expect(events).toEqual(["handler"]);
});
