import { expect, test } from "bun:test";
import { createApp, type Middleware, route } from "../src/index.ts";

type User = { id: string };
type Tenant = { name: string };

const requireAuth: Middleware<{ user: User }> = async (request, next) => {
  const id = request.headers.get("x-user");
  return id === null ? new Response(null, { status: 401 }) : await next({ user: { id } });
};
const loadTenant: Middleware<{ tenant: Tenant }> = (_request, next) =>
  next({ tenant: { name: "soy" } });
const passThrough: Middleware = (_request, next) => next();

const app = createApp({
  routes: [
    route(
      "GET",
      "/posts/:post",
      (_request, { post }, { user, tenant }) => new Response(`${tenant.name}/${user.id}/${post}`),
      { middleware: [passThrough, requireAuth, loadTenant] },
    ),
  ],
});

const call = (user?: string) =>
  app.fetch(new Request("http://localhost/posts/1", { headers: user ? { "x-user": user } : {} }));

test("middleware 提供的資料依序合併後交給 handler", async () => {
  expect(await (await call("ann")).text()).toBe("soy/ann/1");
});

test("每個請求有自己的 context", async () => {
  const bodies = await Promise.all(["a", "b"].map(async (user) => (await call(user)).text()));
  expect(bodies).toEqual(["soy/a/1", "soy/b/1"]);
  expect((await call()).status).toBe(401);
});

// 以下只做型別檢查，不會執行。每個 @ts-expect-error 代表應該編譯失敗的寫法。
export function typeChecks(either: Middleware<{ user: User } | { guest: true }>) {
  const stack = [requireAuth, loadTenant] as const;
  route("GET", "/", (_r, _p, { user, tenant }) => Response.json([user.id, tenant.name]), {
    middleware: stack,
  });

  // @ts-expect-error 沒掛 requireAuth 就沒有 user
  route("GET", "/", (_r, _p, { user }) => Response.json(user));

  // @ts-expect-error passThrough 不提供 user
  route("GET", "/", (_r, _p, { user }) => Response.json(user), { middleware: [passThrough] });

  // @ts-expect-error 聯集不能當成兩者都有
  route("GET", "/", (_r, _p, { user }) => Response.json(user), { middleware: [either] });

  // @ts-expect-error 宣告提供 user，呼叫 next 時就要傳入
  const forgot: Middleware<{ user: User }> = (_request, next) => next();

  // @ts-expect-error 全域 middleware 不能提供資料
  createApp({ routes: [], middleware: [requireAuth] });

  return forgot;
}
