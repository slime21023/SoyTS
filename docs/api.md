# 路由與步驟

## 一個例子

```ts
export const createOrdersApp = (db: Database) =>
  createApp((app) => {
    app.scope("/", [requestLog()], (site) => {
      site.get("/health", () => new Response("ok"));

      site.scope("/orders", [requireUser(db)], (orders) => {
        orders.get("/", async (c) => Response.json(await db.ordersOf(c.user.id)));
        orders.post("/", [body(NewOrder), transaction(db)], async (c) => {
          return Response.json(await c.tx.insert(c.user.id, c.body), { status: 201 });
        });
        orders.get("/:id", [loadOrder(db)], (c) => Response.json(c.order));
      });
    });
  });
```

## 概念

| 概念 | 用途 |
|---|---|
| `createApp(build, options?)` | 建立 app，回傳 `{ fetch }`。選項：`logger`、`maxBodyBytes`、`timeoutMs` |
| `scope(prefix, steps, build)` | 宣告「這個前綴底下都要經過這些步驟」 |
| `get`、`post`、`put`、`patch`、`delete`、`on(method)` | 路由：`(path, handler, options?)` 或 `(path, steps, handler, options?)` |
| guard | 函式：回傳學到的資料，或丟出錯誤拒絕 |
| `wrap` | 包住後面的步驟和 handler |

handler 只有一個參數 `c`：`request`、`params`、`signal`、`route`、`requestId`、`clientAddress`，加上前面步驟提供的資料。

## guard

```ts
const requireUser = (db: Database) =>
  async function requireUser(c: { request: Request }) {
    const user = await db.userOf(c.request);
    if (!user) throw new HttpError(401);
    return { user };
  };
```

- 回傳純物件會併入 `c`，沒有回傳值表示放行。
- **拒絕請求一律丟出錯誤**，轉址也是（`new HttpError(302, { headers: { location } })`）。回傳 `Response` 編譯不會過。
- 參數型別寫出需要什麼，例如 `{ user: User; params: { id: string } }`。順序寫反或缺少前置步驟時編譯失敗。
- 寫成具名函式並標註參數型別。直接內嵌的匿名函式推導不出型別。
- handler 是另外宣告的函式時，工廠的結果要先存成常數：`const newOrder = body(NewOrder)`，再寫 `[newOrder]`。
  直接寫 `[body(NewOrder)]` 只在 handler 內嵌時推導得出來。

## wrap

```ts
const transaction = (db: Database) =>
  wrap<{ tx: Tx }>(async (_c, next) => {
    const tx = await db.begin();
    try {
      const response = await next({ tx });
      await tx.commit();
      return response;
    } catch (error) {
      await tx.rollback();
      throw error;
    }
  });
```

- 後面丟出的錯誤會原樣往外傳。`next()` 只能呼叫一次。
- 宣告 `wrap<{ tx: Tx }>` 就要呼叫 `next({ tx })`。需要前面的資料時寫第二個型別參數：`wrap<void, Base & { user: User }>`。
- **handler 回傳 4xx 的 `Response` 不算例外**，上例會 commit。表示失敗一律丟出錯誤。
- 記 log 的 `wrap` 要用 `try` / `catch`，否則記不到丟出來的 401、404。`requestLog` 已經處理。

## scope

- 別處的路由若可能回應某個 `scope` 前綴底下的路徑，卻沒有它的 guard，建立 app 時丟出 `GuardBypassError`。刻意如此的路由用 `{ bypasses: ["/admin"] }` 標示，例如登入頁。
- 稽核只看 guard。**用來保護的步驟要寫成 guard，不要寫成 `wrap`。**
- 稽核比對的是函式本身。`requireUser(db)` 呼叫兩次是兩個不同的 guard，建立一次再共用。
- 前綴底下的 404、405 和自動的 `OPTIONS` 也會經過該 `scope` 的步驟。
- `scope("/", …)` 代表整個網站，放存取記錄這類步驟。
- 多條路由共用一組步驟時宣告成 `const shared = [a, b] as const`。

拆檔時，模組宣告自己需要什麼：

```ts
export function reports(s: Scope<Context<Base, [ReturnType<typeof requireUser>]>>) {
  s.get("/mine", (c) => Response.json(c.user.id));
}
```

## 路由規則

- `:name` 比對一個非空的區段，`*name` 放在最後、比對至少一個區段。
- 靜態優先於 `:name`，`:name` 優先於 `*name`，由左到右比較，走不通會回溯。結果和註冊順序無關。
- 形狀相同的兩條路由（`/u/:id` 與 `/u/:name`）建立時丟出 `RouteConflictError`。
- **`/a` 與 `/a/` 是不同路徑。**
- 路徑先正規化再比對：`/%61dmin` 視為 `/admin`；`//a`、錯誤的跳脫、控制字元回 400。
- 先比對、後解碼：`%2F` 是參數內容，handler 拿參數組檔案路徑時要自己檢查。
- `HEAD` 由 `GET` 路由回應，不能另外註冊。

## 保證的範圍

`spec/` 的 Dafny 規格證明了比對結果、路徑正規化、稽核和 404/405 的判定。TypeScript 實作靠差異測試和規格比對。
guard 和 `wrap` 的執行順序沒有形式化證明，靠測試。
