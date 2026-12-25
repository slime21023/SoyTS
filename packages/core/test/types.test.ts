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
            if (c.params.post === "bad") throw new Error("失敗");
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

const named = {} as StandardSchemaV1<{ name: string }>;

// 以下只做型別檢查，不會執行。每個 @ts-expect-error 代表應該編譯失敗的寫法。
const schema: StandardSchemaV1<unknown, { name: string }> = {
  "~standard": {
    version: 1,
    vendor: "test",
    validate: (value) => ({ value: value as { name: string } }),
  },
};

const mine = [signedIn.get("/mine").handle((c) => Response.json(c.user.id))];
const nameOnly = (c: { body: { name: string }; tx: Tx }) => new Response(c.body.name);
/** 使用者自己寫的泛型工廠。 */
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
  // handler 另外宣告時，工廠仍可以直接寫在步驟裡。
  post("/d").body(schema).wrap(transaction).handle(nameOnly);
  post("/d").use(parsed(schema)).wrap(transaction).handle(nameOnly);
  // 內嵌的 guard 不必標註參數型別，也可以不回傳資料。
  signedIn
    .get("/e")
    .use((c) => ({ upper: c.user.id.toUpperCase() }))
    .use(async (c) => {
      if (c.upper === "") throw new HttpError(403);
    })
    .use((c) => (c.upper ? { found: 1 } : undefined))
    .handle((c) => Response.json([c.upper satisfies string, c.found satisfies number]));

  // @ts-expect-error 沒有 requireUser 就沒有 user
  get("/d").handle((c) => Response.json(c.user));
  // @ts-expect-error loadPost 需要 user
  get("/e/:post").use(loadPost);
  // @ts-expect-error 路徑沒有 loadPost 需要的參數
  signedIn.get("/e/:other").use(loadPost);
  // @ts-expect-error 沒有宣告 body
  post("/f").wrap(transaction).handle(nameOnly);
  // @ts-expect-error 需要的 guard 外層沒有提供
  group("/g", [], mine);
  // @ts-expect-error 需要的 guard 外層沒有提供
  createApp(mine);
  // @ts-expect-error pattern 裡沒有 name
  get("/g/:id").handle((c) => Response.json(c.params.name));
  // @ts-expect-error 宣告提供 tx，呼叫 next 時就要傳入
  get("/h").wrap(wrap<{ tx: Tx }>((_c, next) => next()));
  // @ts-expect-error 拒絕請求要丟出錯誤
  get("/i").use(() => new Response("no"));
  // @ts-expect-error 有時回傳 Response 也不行
  get("/i").use((c) => (c.route ? { a: 1 } : new Response("no")));
  // @ts-expect-error guard 只能回傳物件
  get("/i").use(() => false);
  // @ts-expect-error 不可覆蓋框架的欄位
  get("/i").use(() => ({ params: {} }));
  // @ts-expect-error 忘了 handle
  createApp([get("/j")]);

  // 有 2xx schema 就回傳 reply()，多出的欄位可以交出，送出前會移除。
  const row = { name: "a", secret: "b" };
  const shared = { 200: named, 404: "找不到" };
  get("/k", { responses: shared }).handle(() => reply(200, row));
  get("/k", { responses: { ...shared, 409: named } }).handle(async () => reply(200, row));
  get("/k", { responses: { 200: named, 202: named, 304: "未變更" } }).handle((c) => {
    if (c.route) return new Response(null, { status: 304 });
    return c.requestId ? reply(200, row) : reply(202, row);
  });
  get("/k", { responses: { 200: "CSV 檔" } }).handle(() => new Response("a,b"));
  // @ts-expect-error 有 schema 就不能自己產生 Response
  get("/k", { responses: shared }).handle(() => Response.json(row));
  // @ts-expect-error 少了 name
  get("/k", { responses: shared }).handle(() => reply(200, { secret: "b" }));
  // @ts-expect-error 沒有宣告 201
  get("/k", { responses: shared }).handle(() => reply(201, row));
  // @ts-expect-error 沒有宣告 responses
  get("/k").handle(() => reply(200, row));
}
