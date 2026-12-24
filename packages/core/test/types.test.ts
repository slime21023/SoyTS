import { expect, test } from "bun:test";
import {
  type Base,
  body,
  type Context,
  createApp,
  HttpError,
  query,
  type Scope,
  type StandardSchemaV1,
  wrap,
} from "../src/index.ts";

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

const app = createApp(
  (s) => {
    s.scope("/posts", [requireUser], (posts) => {
      posts.get("/:post", [loadPost], (c) => new Response(c.post));
      posts.post("/:post", [loadPost, transaction], (c) => {
        if (c.params.post === "bad") throw new Error("失敗");
        c.tx.log.push(c.post);
        return new Response(null, { status: 201 });
      });
    });
  },
  { logger: { info() {}, warn() {}, error() {} } },
);

const call = (path: string, user?: string, method = "GET") =>
  app.fetch(
    new Request(`http://localhost${path}`, { method, headers: user ? { "x-user": user } : {} }),
  );

test("guard 提供的資料依序併入 c，參數在 guard 裡就拿得到", async () => {
  expect(await (await call("/posts/1", "ann")).text()).toBe("ann:1");
  expect((await call("/posts/1")).status).toBe(401);
});

test("wrap 交出資料，並依成敗收尾", async () => {
  events.length = 0;
  expect((await call("/posts/1", "ann", "POST")).status).toBe(201);
  expect((await call("/posts/bad", "ann", "POST")).status).toBe(500);
  expect(events).toEqual(["commit ann:1", "rollback 失敗"]);
});

test("每個請求有自己的 c", async () => {
  const bodies = await Promise.all(
    ["a", "b"].map(async (user) => (await call("/posts/1", user)).text()),
  );
  expect(bodies).toEqual(["a:1", "b:1"]);
});

// 以下只做型別檢查，不會執行。每個 @ts-expect-error 代表應該編譯失敗的寫法。
const schema: StandardSchemaV1<unknown, { name: string }> = {
  "~standard": {
    version: 1,
    vendor: "test",
    validate: (value) => ({ value: value as { name: string } }),
  },
};

export function reports(s: Scope<Context<Base, [typeof requireUser]>>) {
  s.get("/mine", (c) => Response.json(c.user.id));
}

export function typeChecks() {
  const shared = [requireUser, loadPost] as const;
  createApp((s) => {
    s.get("/:post", shared, (c) => Response.json([c.post, c.user.id]));
    // 泛型工廠直接寫在陣列裡
    s.post("/a", [body(schema), query(schema)], (c) => Response.json([c.body.name, c.query.name]));
    s.get("/b/:id", (c) => Response.json([c.params.id, c.requestId, c.route]));
    s.scope("/c", [requireUser], reports);

    // @ts-expect-error 沒有 requireUser 就沒有 user
    s.get("/d", (c) => Response.json(c.user));
    // @ts-expect-error loadPost 需要 user 和 post 參數
    s.get("/e/:post", [loadPost], (c) => Response.json(c.post));
    // @ts-expect-error 順序寫反
    s.get("/f/:post", [loadPost, requireUser], (c) => Response.json(c.post));
    // @ts-expect-error 模組需要的 guard 外層沒有提供
    reports(s);
    // @ts-expect-error pattern 裡沒有 name
    s.get("/g/:id", (c) => Response.json(c.params.name));
    // @ts-expect-error 宣告提供 tx，呼叫 next 時就要傳入
    s.get("/h", [wrap<{ tx: Tx }>((_c, next) => next())], (c) => Response.json(c.tx));
  });
}
