# 路由與步驟

路由先宣告成物件，再交給 `createApp` 組裝。

## 一個例子

```ts
// orders.ts：宣告
const { get, post } = routes<SignedIn>();

export function orderRoutes(db: Database) {
  const loadOrder = loadOrderFrom(db);
  const transaction = transactionOn(db);
  return {
    list: get("/").handle(async (c) => Response.json(await db.ordersOf(c.user.id))),
    create: post("/").body(NewOrder).wrap(transaction).handle(createOrder),
    show: get("/:id").use(loadOrder).handle((c) => Response.json(c.order)),
  };
}

// app.ts：組裝
const { get, group } = routes();

export const createOrdersApp = (db: Database) =>
  createApp([
    group("/", [requestLog()], [
      get("/health").handle(() => new Response("ok")),
      group("/orders", [requireUserWith(db)], orderRoutes(db)),
    ]),
  ]);
```

## 概念

| 概念 | 用途 |
|---|---|
| `routes<C>()` | 取得宣告用的函式：`get`、`post`、`put`、`patch`、`delete`、`on(method)`、`socket`、`group` |
| `get(path, options?)` 等 | 開始宣告一條路由。選項：`bypasses`、`maxBodyBytes`、`timeoutMs`、`responses`、`hidden` |
| `.body`、`.form`、`.query`、`.pathParams`、`.headers`、`.cookies` | 用 schema 驗證，結果放進 `c` 的同名欄位 |
| `.stream(...types)` | 檢查 Content-Type，把還沒讀取的 body 放進 `c.stream` |
| `.use(guard)` | guard 是函式：回傳學到的資料，或丟出錯誤拒絕 |
| `.wrap(step)` | 包住後面的步驟和 handler |
| `reply(status, data, { headers }?)` | handler 的回傳值，送出前依 `responses` [過濾](#過濾回應) |
| `.handle(handler)` | 寫上 handler，完成宣告。忘了寫會編譯失敗 |
| `group(prefix, steps, items)` | 宣告「這個前綴底下都要經過這些步驟」 |
| `createApp(items, options?)` | 組裝成 app，回傳 `{ fetch, routes }`。選項：`logger`、`maxBodyBytes`、`timeoutMs` |

- 步驟由左到右執行，外層 `group` 的步驟最先。
- handler 只有一個參數 `c`：`request`、`params`、`signal`、`route`、`requestId`、`clientAddress`，加上前面步驟提供的資料。
- `items` 是陣列或有名字的物件。模組回傳物件時，測試可以直接取出某一條路由。
- **宣告了卻沒有放進 `createApp` 的路由不會生效，也不會有警告。**
- 每次呼叫都回傳新的物件，寫到一半的宣告可以共用：`const own = (path) => get(path).use(loadOrder)`。

## guard

```ts
const requireUserWith = (db: Database) =>
  async function requireUser(c: { request: Request }) {
    const user = await db.userOf(c.request);
    if (!user) throw new HttpError(401);
    return { user };
  };
```

- 回傳純物件會併入 `c`，沒有回傳值表示放行。帶有自己的 `__proto__` 時（例如直接回傳 `JSON.parse` 的結果）會被拒絕。
- **拒絕請求一律丟出錯誤**，轉址也是（`new HttpError(302, { headers: { location } })`，沒有 `location` 會丟錯誤）。回傳 `Response` 編譯不會過。
- 參數型別寫出需要什麼，例如 `{ user: User; params: { id: string } }`。順序寫反或缺少前置步驟時編譯失敗。
- 共用的 guard 寫成具名函式並標註參數型別。只用一次的可以內嵌：`.use((c) => …)`，型別會自動推導。
- `group` 的步驟是陣列，內嵌的匿名函式推導不出型別，要用具名函式。

## wrap

```ts
const transactionOn = (db: Database) =>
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
- **逾時會讓 `next()` 丟出錯誤，但 handler 不會停下來。** 這時交易已經 rollback，handler 之後的寫入不可以再送出去。`tx` 結束後再使用要丟出錯誤，postgres.js 和 Kysely 已經如此。node-postgres（`pg`）和架在它上面的 Drizzle 不會：連線已經還給連線池，寫入會直接生效，或混進別的請求的交易。用它們時，失敗就以 `client.release(true)` 關掉連線，或在每次寫入前呼叫 `c.signal.throwIfAborted()`。
- 記 log 的 `wrap` 要用 `try` / `catch`，否則記不到丟出來的 401、404。`requestLog` 已經處理。
- `wrap` 把錯誤轉成 5xx 回應時，`createApp` 仍會把原本的錯誤寫進 log，不必自己記。

## group

- 別處的路由若可能回應某個 `group` 前綴底下的路徑，卻沒有它的 guard，建立 app 時丟出 `GuardBypassError`。刻意如此的路由用 `{ bypasses: ["/admin"] }` 標示，例如登入頁。
- 稽核只看 guard。**用來保護的步驟要寫成 guard，不要寫成 `wrap`。**
- 稽核比對的是函式本身。`requireUserWith(db)` 呼叫兩次是兩個不同的 guard，建立一次再共用。
- 前綴底下的 404、405 和自動的 `OPTIONS` 也會經過該 `group` 的步驟。
- `group("/", …)` 代表整個網站，放存取記錄這類步驟。
- 同一個前綴只能宣告一次。

路由需要外層提供資料時，用型別參數寫出來。放進沒有提供它的 `group` 會編譯失敗：

```ts
type SignedIn = Context<Base, [ReturnType<typeof requireUserWith>]>;
const { get } = routes<SignedIn>();

export const reports = [get("/mine").handle((c) => Response.json(c.user.id))];
```

## 表單

`.form(schema)` 讀取表單，結果放進 `c.form`。兩種格式都接受，不必另外設定：

| Content-Type | 用途 |
|---|---|
| `application/x-www-form-urlencoded` | HTML 表單的預設格式、OAuth 2.0 的 token 端點、Slack 和 Twilio 等 webhook。不能傳檔案 |
| `multipart/form-data` | [檔案上傳](#檔案上傳) |

```ts
const TokenRequest = v.object({
  grant_type: v.literal("client_credentials"),
  scope: v.optional(v.string()),
});

post("/token").form(TokenRequest).handle((c) => issueToken(c.form));
```

- 文字欄位都是字串，數字要在 schema 裡轉換。
- 重複出現的名稱是陣列，只有一個時不是。可以重複的欄位兩種都要接受：`v.union([v.string(), v.array(v.string())])`。
- 格式錯誤回 400，超過上限回 413，不是這兩種格式回 415，不符合 schema 回 422。
- webhook 的簽章若是對原始內容計算，在 `.form` 前面的 guard 用 `await c.request.clone().text()` 取得。
- 一條路由只能宣告一個 `.body`、`.form` 或 `.stream`，否則宣告時報錯。

### 防範 CSRF

**用 cookie 登入時，`.form` 的路由要另外防範 CSRF。** 別的網站可以讓瀏覽器直接送出這兩種表單，不會先發預檢，cookie 也可能一起帶上。用 `Authorization` header 登入，或像 webhook 一樣檢查簽章的路由不受影響。

登入的 cookie 設定 `SameSite=Lax` 或 `Strict`，再用 guard 擋下其他網站送來的請求：

```ts
function rejectCrossSite(c: { request: Request }) {
  if (c.request.headers.get("sec-fetch-site") === "cross-site") throw new HttpError(403);
}
```

- 瀏覽器只在 HTTPS 和 localhost 送出 `Sec-Fetch-Site`，太舊的瀏覽器也沒有，所以兩種做法要一起用。
- 同一個網域的其他子網域是 `same-site`，上例會放行。子網域不可信任時也要擋下。
- 沒有 body 的 `POST` 和接受 `text/plain`、`*/*` 的 `.stream` 有同樣的風險。`.body` 只接受 JSON，瀏覽器會先發預檢。

### 檔案上傳

檔案只能用 `multipart/form-data` 傳送，收到的是標準的 `File`：

```ts
const Avatar = v.object({
  title: v.string(),
  file: v.pipe(v.file(), v.mimeType(["image/png", "image/jpeg"]), v.maxSize(5_000_000)),
});

post("/avatar", { maxBodyBytes: 6_000_000 })
  .form(Avatar)
  .handle(async (c) => {
    await storage.put(crypto.randomUUID(), c.form.file.stream());
    return new Response(null, { status: 204 });
  });
```

- **預設上限是 1 MiB，要接收更大的檔案就調整 `maxBodyBytes`。** 它計算整個 body，要比檔案的上限大一些。
- **整個 body 會留在記憶體裡。** 需要的記憶體可能是檔案大小的數倍，再乘上同時上傳的數量。大檔案用下面的串流。
- 接收 body 的時間也算在 `timeoutMs`（預設 30 秒）裡，要讓慢速網路傳完就放寬。
- 需要登入的上傳，把 guard 放在 `.form` 前面，沒有登入就不會讀取檔案。
- **`file.name` 和 `file.type` 由用戶端決定，不可信任。** 不要拿檔名組路徑，存檔時自己產生名稱。格式很重要時檢查檔案內容。
- 接收多個檔案的欄位，單一檔案和陣列都要接受：`v.union([v.file(), v.array(v.file())])`。
- 沒有選檔案的欄位視為沒有送出，schema 用 `v.optional`。Workers 收到的是空字串，見 [workers.md](workers.md)。

### 大檔案

讓用戶端直接用檔案內容當 body，用 `.stream` 寫出接受的 Content-Type。handler 邊收邊處理，不會整個留在記憶體裡：

```ts
put("/files/:id", { maxBodyBytes: 2 ** 30, timeoutMs: 600_000 })
  .use(requireUser)
  .stream("application/pdf", "image/*")
  .handle(async (c) => {
    await storage.put(c.params.id, c.stream);
    return new Response(null, { status: 204 });
  });
```

- 超過 `maxBodyBytes` 或用戶端斷線時，讀取會丟出錯誤。寫到一半的檔案要自己清掉。
- 其他的 Content-Type 回 415。`*/*` 接受任何內容。Content-Type 由用戶端決定，格式很重要時要檢查內容。
- 檔案以外的資料放在路徑或 query string，用 `.pathParams`、`.query` 驗證，也會列入 OpenAPI 文件。

## header 與 cookie

`.headers(schema)` 和 `.cookies(schema)` 驗證後放進 `c.headers`、`c.cookies`，不符合回 422，也會列入 OpenAPI 文件：

```ts
const Tenant = v.object({ "x-tenant-id": v.pipe(v.string(), v.uuid()) });
const Preferences = v.object({ theme: v.optional(v.picklist(["light", "dark"]), "light") });

get("/dashboard")
  .headers(Tenant)
  .cookies(Preferences)
  .handle((c) => show(c.headers["x-tenant-id"], c.cookies.theme));
```

- **header 的名稱要用小寫**，寫成大寫時編譯失敗。重複出現的 header 會以逗號合併成一個字串。
- 值都是字串，數字要在 schema 裡轉換。
- **schema 用一般的 `object`，不要用 `strictObject`。** 瀏覽器和代理會加上許多其他的 header，cookie 也可能來自同網域的其他服務。
- cookie 的值會做 URL 解碼，解不開的維持原樣。重複出現的名稱取第一個。
- **驗證格式不等於登入。** 登入用的 `Authorization` 和 session cookie 由 guard 檢查，並用 [`describeSecurity`](#登入方式) 標明。
- `socket` 也可以使用，在建立連線之前驗證。瀏覽器的 WebSocket 不能自訂 header，只能帶 cookie。

## 即時推送（SSE）

伺服器單向推送用 Server-Sent Events。先用 `events` 宣告有哪些事件，再用它回應：

```ts
const OrderEvents = events({ order: OrderView });

get("/:id/events", { responses: { 200: OrderEvents } })
  .use(loadOwnOrder)
  .handle((c) =>
    OrderEvents.respond(c, async function* () {
      for await (const order of db.watchOrder(c.order.id, c.signal)) {
        yield { event: "order", data: order };
      }
    }),
  );
```

- 宣告了 `events` 的路由只能回傳它的 `respond()`，自己產生的 `Response` 編譯不會過。
- 每筆資料依 schema 驗證，送出的是驗證後的結果，schema 沒有的欄位會不會移除由驗證工具決定。事件名稱或資料的型別不對時編譯失敗。
- **等待資料的程式要使用 `c.signal`。** 用戶端離線或服務開始關閉時它會中止。沒有使用它的來源不會停止。
- **正常結束後，瀏覽器的 `EventSource` 仍會重新連線。** 要結束就送一個代表完成的事件，讓前端呼叫 `close()`。
- 有寫 `id` 時，重新連線的請求會帶 `Last-Event-ID`，用 `.headers` 讀取並接續。它由用戶端提供，不可信任。
- 開始回應後才發生的錯誤不能再改變狀態碼，所以直接斷線。登入、404 這類檢查寫成 guard，在開始之前完成。
- 這類錯誤由 `createApp` 的 `logger` 記一筆「回應傳送失敗」，帶有請求 ID 和路徑。用戶端離線造成的不記。
- **自己用 `new Response(stream)` 回傳的串流，在 Bun 上出錯只會印到 stderr，在 Workers 只出現在平台的紀錄。** 需要寫進 `logger` 時，在來源裡用 `try` / `catch` 記錄後再丟出。Node 會寫進 adapter 的 `logger`。
- 外層的 `wrap` 在開始串流時就結束了，交易不會涵蓋來源裡的程式。
- 每 15 秒沒有事件就送一行註解，避免代理切斷連線。用 `events(schemas, { heartbeatMs })` 調整。
- `EventSource` 不能帶 `Authorization`。用 Bearer token 登入的前端改用 `fetch` 讀取串流。
- 用戶端讀得慢，來源就跟著慢，資料不會堆在記憶體裡。

## WebSocket

雙向溝通用 `socket` 宣告，Bun、Node 與 Workers 都支援。只需要伺服器推送時用 [SSE](#即時推送sse)，它比較簡單，瀏覽器也會自動重新連線。

```ts
const { socket } = routes<SignedIn>();
const ChatInput = v.pipe(v.string(), v.parseJson(), v.object({ text: v.string() }));

socket("/rooms/:id", { origins: ["https://app.example.com"], maxMessageBytes: 65_536 })
  .use(loadRoom)
  .handle(async (c) => {
    const leave = c.room.join(c.socket);
    try {
      for await (const message of c.socket) {
        const { text } = await validate(ChatInput, message);
        await c.socket.send(JSON.stringify({ received: text }));
      }
    } finally {
      leave();
    }
  });
```

- 步驟在建立連線之前執行。guard 丟出錯誤時回一般的 401、403，不會連線。稽核和一般路由相同。
- 文字訊息是字串，二進位訊息是 `Uint8Array`。handler 結束就關閉連線。
- **`await c.socket.send(…)` 會等用戶端收下資料，Workers 除外。** 沒有等待而累積超過 16 MiB 時，連線會被切斷。
- 用戶端離線或服務開始關閉時，`for await` 會結束，`c.signal` 會中止。等待其他資料時要使用 `c.signal`。

| 選項 | 預設 | 說明 |
|---|---|---|
| `origins` | 同一個主機 | 允許哪些網站的網頁連線，`"*"` 開放給所有網站 |
| `maxMessageBytes` | 1 MiB | 單則訊息的上限，最多 16 MiB |
| `timeoutMs` | 同 `createApp` | 只限制步驟，不限制連線的時間 |
| `bypasses` | | 和一般路由相同 |

| 關閉代碼 | 原因 |
|---|---|
| 1000 | handler 正常結束 |
| 1001 | 服務關閉 |
| 1008 | handler 丟出 `ValidationError` 或 4xx 的 `HttpError`，不寫 log。在 Workers 也可能是來不及處理訊息 |
| 1009 | 訊息超過上限 |
| 1011 | handler 丟出其他錯誤，寫進 log |

- **`origins` 不能取代登入。** 不是瀏覽器的用戶端可以不帶或偽造 `Origin`，身分要由 guard 檢查。
- 瀏覽器的 WebSocket 不能帶 `Authorization`。用 cookie，或先呼叫 API 換一張短效、只能用一次的票券放進 query string。
- 權限只在連線時檢查。需要立刻撤銷時，由 app 關閉連線。
- 外層的 `wrap` 只包住握手，記到的狀態碼是 101。`socket` 沒有 `.wrap`。
- 送出的內容不會自動過濾，要用 `validate` 的結果。
- 廣播由 app 自己保存連線，寫法見 `examples/chat`。多個副本之間要透過 Redis 這類服務傳遞，Workers 要用 [Durable Object](workers.md#websocket-與-durable-object)。
- 同一個路徑不能同時宣告 `get` 和 `socket`。不支援壓縮。用戶端要求子協定時回覆第一個，不檢查內容。

## CORS

前端和 API 不在同一個來源（協定、主機、port 任一不同）時，把 `cors` 放在 `group` 的第一個步驟：

```ts
group("/", [cors({ origins: ["https://app.example.com"] }), telemetry(), requestLog()], site)
```

| 選項 | 預設 | 說明 |
|---|---|---|
| `origins` | 必填 | 完整的來源，或用 `"*"` 開放給所有網站。寫法不合法時建立就報錯 |
| `credentials` | `false` | 允許瀏覽器帶 cookie，不可搭配 `"*"`。用 `Authorization` header 時不需要 |
| `methods`、`headers` | 依預檢的要求 | 限制允許的方法與請求 header |
| `exposeHeaders` | `["x-request-id"]` | 前端可以讀取的回應 header |
| `maxAgeSeconds` | 600 | 瀏覽器沿用預檢結果的秒數 |

- 預檢由 `cors` 直接回 204，不經過後面的 guard，因為瀏覽器的預檢不帶憑證。真正的請求照常檢查。
- 路徑不存在時預檢也回 204，不透露有哪些路徑。
- 寫在單一路由上、放在 guard 後面，或同一條路徑經過兩個 `cors` 時，`createApp` 會報錯。
- 放在其他 `wrap` 前面。否則逾時的 503 不會帶 CORS header。放在最前面時，預檢不會出現在 log 和 trace。
- `cors` 只放在某個前綴時，用 `bypasses` 寫在 `group` 外面的路由不會帶 CORS header。
- handler 自己設定了 `Access-Control-Allow-Origin` 就保留。
- **CORS 不能防止 CSRF。** 不在名單的網站只是讀不到回應，請求仍可能執行。用 cookie 登入時要[另外防範](#防範-csrf)。

## 過濾回應

`responses` 宣告了 2xx schema 的路由，handler 用 `reply(狀態碼, 資料)` 交出資料。框架依 schema 驗證，只送出宣告過的欄位：

```ts
const UserView = v.object({ id: v.string(), name: v.string() });

get("/me", { responses: { 200: UserView } })
  .handle((c) => reply(200, c.user)); // c.user.passwordHash 不會送出

reply(201, order, { headers: { location: `/orders/${order.id}` } });
```

| 情況 | 結果 |
|---|---|
| 資料多了欄位 | 移除後送出 |
| 資料少了欄位、型別不符，或用了沒宣告的狀態碼 | 編譯失敗。執行時才發現就回 500，log 只記欄位名稱 |
| 宣告了 2xx schema，卻回傳 `Response` | 同上 |
| 狀態碼只寫了說明，例如檔案、204、304 | 照常回傳 `Response` |

- **會不會移除欄位由驗證工具決定。** Valibot 與 Zod 的 `object` 會移除，`looseObject` 不會。ArkType 預設保留，要在 schema 加上 `"+": "delete"`。用 `send()` 測試實際送出的內容。
- **沒有宣告 2xx schema 的路由、`HttpError` 的 `extensions`、`wrap` 自己產生的 `Response` 都不過濾。**
- 過濾在外層的 `wrap` 之前執行，資料不符合時交易會 rollback。
- schema 的轉換會生效，handler 交出轉換前的資料。
- 直接呼叫 handler 得到的是還沒過濾的 `{ status, data, headers }`。

## OpenAPI 文件

請求格式取自 `.body`、`.form`、`.stream`、`.query`、`.pathParams`、`.headers`、`.cookies`。回應用 `responses` 依狀態碼宣告：

```ts
const OutOfStock = v.pipe(v.object({ left: v.number() }), v.description("庫存不足"));

post("/", { responses: { 201: Order, 404: "找不到商品", 409: OutOfStock } })
  .body(NewOrder)
  .handle((c) => {
    if (soldOut) throw new HttpError(409, { extensions: { left: 0 } });
    return reply(201, order);
  });
```

| 宣告 | 2xx | 4xx、5xx |
|---|---|---|
| 字串 | 說明，沒有 body | 說明，格式是標準的 problem+json |
| schema | `application/json` 的格式 | `HttpError` 的 `extensions`，會加上 `type`、`title`、`status`、`detail` |

- schema 自己的 description 會成為回應的說明。同一個狀態碼有多種格式時用 union。3xx 只能寫字串。
- 有驗證的路由自動列出 422，有 `.body`、`.form` 或 `.stream` 的列出 400、413、415。宣告同一個狀態碼的 schema 時，兩種格式並列。
- 每條路由都有 `default`，代表其他錯誤，例如 guard 丟出的 403。要單獨列出就寫進 `responses`，共用的部分用物件展開。
- 有 2xx schema 的路由會照著[過濾回應](#過濾回應)。其他宣告只用來產生文件，執行時不檢查。
- SSE 寫 `200: events({ … })`，列為 `text/event-stream`。OpenAPI 3.1 不能描述單一事件，各事件的格式放在擴充欄位 `x-events`。
- `.form` 列出兩種格式。schema 有檔案欄位（`format: "binary"`）時只列 `multipart/form-data`。
- `hidden: true` 的路由不列入文件。
- `.headers` 不能包含 `authorization`、`accept`、`content-type` 和 `cookie`，否則產生失敗。它們分別用 `describeSecurity`、`responses`、`.body` 這類步驟和 `.cookies` 描述。
- `*name` 路由和無法轉換的 schema 會讓產生失敗，不會默默略過。

### 登入方式

在檢查身分的 guard 標明它接受什麼，經過它的路由就會列為需要登入，並自動加上 401：

```ts
const requireUserWith = (db: Database) => {
  async function requireUser(c: { request: Request }) {
    // …
  }
  return describeSecurity(requireUser, { bearer: { type: "http", scheme: "bearer" } });
};
```

- 內容是 OpenAPI 的 Security Scheme：`http`、`apiKey`（header、cookie、query）、`oauth2`、`openIdConnect`、`mutualTLS`。
- 一個 guard 寫多種時擇一即可，例如 `{ bearer: …, session: … }`。經過多個有標明的 guard 時，每個都要符合。
- **只用來產生文件，不檢查請求。** 它回傳原本的 guard，稽核不受影響。
- 沒登入也放行的 guard 不要標明，否則文件會寫成一定要登入。
- 文件不列出 OAuth 的 scope 要求，也不列出角色。需要時寫進 `responses` 的 403 說明。

產生與掛載見 [packages.md](packages.md#openapi-文件)。

## 測試

| 對象 | 做法 |
|---|---|
| handler、guard | 直接呼叫函式 |
| `wrap` | 呼叫 `.around(c, next)` |
| 單一路由 | `send(route, …)`，WebSocket 用 `connect(route, …)` |
| 存取控制 | `app.fetch(request)`，用完整的 app |

```ts
import { send } from "@soyts/core/testing";

const { create } = orderRoutes(fakeDatabase);
const response = await send(create, { given: { user }, body: { item: "", quantity: 1 } });
expect(response.status).toBe(422);
```

- `given` 是外層 `group` 會提供的資料，`params` 是路徑參數。漏給時編譯失敗。
- `body` 以 JSON 送出。測試表單和上傳時給 `URLSearchParams`、`FormData` 或 `Blob`，會原樣送出。
- 驗證、步驟、時限與錯誤轉換都和正式執行相同。5xx 的原因寫進 `logger`，預設是 `console`。
- WebSocket 用 `connect`，參數和 `send` 相同，不必啟動伺服器。被拒絕時丟出錯誤，`cause` 是收到的 `Response`：

```ts
const client = await connect(rooms, { given: { user }, params: { id: "7" } });
client.send("hi");
expect(await client.receive()).toBe("hi");
client.close();
```

- **`send` 和 `connect` 不執行外層 `group` 的步驟，不能證明路由受到保護。**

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
