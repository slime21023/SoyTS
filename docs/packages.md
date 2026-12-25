# 套件規劃

只有「相依的平台」或「發佈與安裝的對象」不同時，才拆成獨立套件。

| 套件                  | 內容                                      | 可用的 API       | 可相依的內部套件           |
| --------------------- | ----------------------------------------- | ---------------- | -------------------------- |
| `@soyts/core`         | 路由、組裝、生命週期，以及框架的 interface | 只有 Web API     | 無（外部只相依 `croner`）         |
| `@soyts/adapter-bun`  | 在 Bun 上啟動 app                         | Web API、Bun     | `core`                     |
| `@soyts/adapter-node` | 在 Node.js 上啟動 app                     | Web API、Node.js | `core`（外部只相依 `ws`）  |
| `@soyts/adapter-workers` | 次要平台 Cloudflare Workers | Web API、Workers | `core`                 |
| `@soyts/otel`         | 用 OpenTelemetry 記錄 trace 與指標        | 只有 Web API     | `core`（外部只相依 `@opentelemetry/api`） |
| `@soyts/swagger-ui`   | 顯示 OpenAPI 文件的網頁                   | 只有 Web API     | 無（Swagger UI 內嵌在套件裡）             |
| `@soyts/conformance`  | adapter 都要通過的行為測試，不發佈        | Web API、Node.js | `core`                     |
| `@soyts/cli`          | 開發與建置指令（`soyts`）          | Bun              | 無                         |
| `examples/basic`      | 組裝範例，兼作執行檔的整合測試            |                  | 全部                       |
| `examples/chat`       | 聊天室：WebSocket 與廣播                  |                  | `core`、`adapter-bun`、`adapter-node` |
| `examples/orders`     | 訂單服務：登入、權限、交易，檢驗 API      |                  | 全部                       |

## 規則

- `core` 不知道任何 adapter 或 CLI 的存在。
- adapter 之間不互相相依。共用的程式碼若只用 Web API，放進 `core`。
- CLI 是開發工具，不進入 app 的執行檔，所以不與 `core`、adapter 綁在一起。
- 設定、log、排程等功能先放在 `core`，需要分開匯入時用 subpath export，不另開套件。
- 其他 WinterTC 環境可以直接使用 `App.fetch`，有平台專屬需求時才新增 adapter。直接使用時沒有用戶端位址、關閉通知和 WebSocket。Workers 的 adapter 只有 `createFetch(app)`，負責 WebSocket 和用戶端位址，見 [workers.md](workers.md)。

## `core` 收什麼

同時符合三點才收：框架靠它運作、實作確實會替換、只用 Web API 就能表達。

- 路由、組裝和步驟的寫法見 [api.md](api.md)。測試單一路由的 `send` 在 `@soyts/core/testing`，不會進入 app 的執行檔。路由比對在 `src/router/`，有 `spec/` 的 Dafny 規格。
- 生命週期是 `start` / `stop`。啟動依陣列順序，關閉反向。啟動失敗時關閉已啟動的元件，超過 8 秒（`rollbackTimeoutMs`）就放棄並丟出啟動錯誤。逾時的元件若在這段時間內啟動完成，也會關閉。
- 資料庫、快取、佇列的 interface 由 app 自己定義。

## 錯誤與驗證

- 要回錯誤時丟出 `HttpError`。回應是 RFC 9457 的 `application/problem+json`。轉址（301、302、303、307、308）也用它，回應沒有 body。
- 其他錯誤一律回 500，不附細節。5xx 寫進 log，4xx 不寫。用戶端先離線造成的失敗也不寫，`requestLog` 把它記成 499。
- `wrap` 的 `next()` 遇到錯誤時丟出例外。要轉換領域錯誤用 `try` / `catch`，要拿到狀態碼用 `toProblemResponse(error)`。
- 驗證接受任何 Standard Schema 工具：路由的 `.body`、`.form`、`.query`、`.pathParams`、`.headers`、`.cookies`，其他地方用 `validate`。

## 設定與啟動

- 設定是一般物件，啟動時用 `validate(schema, process.env)` 驗證一次。`core` 不讀環境變數。
- `validate` 失敗丟出 `ValidationError`。訊息只列欄位名稱，原因在 `error.issues`。在請求裡丟出時轉成 422，所以驗證伺服器自己的資料（例如上游回應）要接住它。
- AOT 執行檔不會自動讀 `.env`，要提供真正的環境變數。
- `app.ts` 只組裝，不碰特定平台。`service.ts` 讀設定、建立元件，回傳 `Service`。`main.ts` 選 adapter 並呼叫 `run`。

```ts
// service.ts
export const myService = (async ({ env, logger }) => {
  const config = await validate(ConfigSchema, env);
  const db = createDatabase(config.DATABASE_URL);
  return {
    app: createMyApp({ db, logger }),
    port: config.PORT,
    parts: [db],
    jobs: config.RUN_JOBS ? [purgeExpired(db, logger)] : [],
  };
}) satisfies DefineService;

// main.ts
import { run } from "@soyts/adapter-bun";
await run(myService, { logger: createJsonLogger() });
```

- `parts` 依啟動順序排列，關閉時反向。HTTP 服務和定時任務自動排在最後。所有元件共用同一個關閉期限：前面的元件用完時間，後面的仍會呼叫 `stop`，但不會等它完成。
- 這個函式只建立物件，連線放在元件的 `start`。`startTimeoutMs`（預設 30 秒）不包含函式本身的時間。
- 關閉時等進行中的請求和串流完成。`shutdownTimeoutMs` 用掉四分之三時切斷剩下的連線並記一筆警告，`c.signal` 會中止，串流的來源會收到 `cancel`。只要元件都關閉，代碼仍是 0。
- 啟動失敗時寫一筆 log，以代碼 1 結束。啟動到一半收到訊號時，中止啟動並關閉已啟動的元件，不等 `shutdownDelayMs`。關閉期間再收到訊號就立刻結束。
- 不影響服務的元件（例如送出監控資料）用 `bestEffortStop(part, { name, logger })` 包住：最多等 3 秒，關閉失敗只記警告。
- 測試時直接呼叫 `myService({ env, logger })`，用回傳的 `app.fetch` 送請求，不必啟動程序。
- 啟動和關閉的邏輯在 `@soyts/core/host` 的 `runOn`，只有寫 adapter 時需要。adapter 提供 `Host`：`env`、`createServer`、`onSignal`、`exit`。

## 可觀測性

- 每個回應都有 `X-Request-ID`，handler 用 `c.requestId`，只有 `request` 的地方用 `getRequestId(request)`。請求帶了格式正確的值就沿用，所以它只能用來追查，不能當成可信的識別。
- 請求 log 要把 `requestLog()` 放進 `group("/", …)` 才有。記路徑和路由樣式，不記 query string、header 和 body。
- `createJsonLogger()` 每筆輸出一行 JSON。預設的 logger 是 `console`。
- 深層的程式要帶請求 ID 時，由 handler 往下傳。`core` 不使用 `AsyncLocalStorage`。

### trace 與指標

`@soyts/otel` 只呼叫 OpenTelemetry 的 API。取樣和匯出由 app 註冊 SDK 決定，沒有註冊時不記錄也不報錯。

```ts
group("/", [telemetry(), requestLog({ logger })], site)
return { app, port, jobs: [observed(cleanup)] };
```

| | span | 指標（秒） |
|---|---|---|
| `telemetry()` | `GET /orders/:id` | `http.server.request.duration` |
| `observed(job)` | `job <名稱>` | `soyts.job.duration` |

- `telemetry()` 放在 `group("/", …)` 的第一個，才量得到其他步驟。只有 `cors()` 要在它前面。名稱與屬性依照 OpenTelemetry 的 HTTP 規範，不記 query string、header 和 body。
- 只有 5xx 標成錯誤。用戶端先離線造成的失敗沒有狀態碼，`error.type` 是 `client_disconnected`。
- 後面的步驟用 `c.span` 加屬性。拆檔的路由用 `Context<Base, [ReturnType<typeof telemetry>]>` 宣告。
- span 的 `soyts.request_id` 和 log 的 `requestId` 相同，用它互相查找。log 不帶 trace ID。
- 註冊 `W3CTraceContextPropagator` 才會沿用請求的 `traceparent`。它由用戶端指定，和請求 ID 一樣不可信任。對外的服務要注意：SDK 預設照上游的取樣決定，用戶端可以讓自己的請求一定記錄，或不留下 trace。
- 資料庫等子 span 要自動接上，app 就註冊 `AsyncLocalStorageContextManager`。`core` 和 `@soyts/otel` 都不使用 `AsyncLocalStorage`。
- adapter 直接拒絕的請求（400、501）不會記錄。
- 匯出的設定見 `examples/orders/src/telemetry.ts`。它在 `parts` 排第一個，最後才關閉，並用 `bestEffortStop` 限制等待收集器的時間。

## OpenAPI 文件

文件在開發與建置時產生成 JSON 檔，app 匯入後用一般的路由提供。執行期不產生，執行檔也不含產生器。

```ts
// openapi.ts：只在產生時執行
import { openapi } from "@soyts/core/openapi";

const app = createMyApp({ db: fakeDatabase, logger: console });
export default openapi(app, { info: { title: "My API", version: "1.0.0" } });

// service.ts
import document from "./openapi.json" with { type: "json" };
// createMyApp({ …, docs: { path: config.DOCS_PATH, pagePath: config.DOCS_PAGE_PATH, document } })

// app.ts：路徑由 app 決定，要保護就放進有 guard 的 group
get(docs.path, { hidden: true }).handle(() => Response.json(docs.document));
get(docs.pagePath, { hidden: true }).handle(swaggerUi(docs.document));
```

- `soyts dev` 和 `soyts build` 加上 `--openapi src/openapi.ts`，會先更新 `src/openapi.json`。用 Node 或其他工具時執行 `soyts openapi src/openapi.ts`。
- `openapi.ts` 不可匯入 `openapi.json`，也不要匯入 `service.ts`，否則第一次產生會失敗。
- `openapi.json` 要提交，型別檢查才找得到它。CI 在建置之前執行 `soyts openapi src/openapi.ts --check`，過期就失敗。
- **文件反映的是 `openapi.ts` 組裝的 app。** 依設定開關的路由要在這裡決定列不列入。
- 文件會列出所有沒有 `hidden` 的路由，包含需要權限的。
- schema 用 [Standard JSON Schema](https://github.com/standard-schema/standard-schema) 轉換，Zod 和 ArkType 已經內建。Valibot 要用 `convert` 接上 `@valibot/to-json-schema`，見 `examples/orders/src/openapi.ts`。
- JSON Schema 沒有檔案型別。Zod 的 `z.file()` 已經內建，Valibot 的 `v.file()` 要在 `convert` 轉成 `{ type: "string", format: "binary" }`，網頁才會顯示選擇檔案的按鈕。`v.maxSize`、`v.mimeType` 也要用 `overrideAction` 轉換，上限和類型才會出現在文件裡。
- 版本是 OpenAPI 3.1。結果是一般物件，要加 `servers` 就展開後自己補。登入方式見 [api.md](api.md#登入方式)。
- 同名但內容不同的 schema 會加上編號，例如 `Order_2`。請求和回應的格式不完全相同時也會發生。

### 文件網頁

`@soyts/swagger-ui` 的 `swaggerUi(document)` 回傳一般的 handler，顯示 Swagger UI，可以登入並試打 API。

- 文件和 Swagger UI 都內嵌在同一個網頁，約 2 MB，不連到其他網站，也不需要另外提供 JSON 的路由。沒有匯入就不會進執行檔。
- 試打會送出真正的請求。登入資料只留在該分頁的記憶體，重新整理就清除。
- 沒有寫 `servers` 時，請求送到網頁所在的網站。
- 不能從網頁完成 OAuth 的授權碼流程，因為沒有提供轉址用的頁面。cookie 登入要先在同一個網站登入，網頁不能自己設定 cookie。
- 網站若用 `Content-Security-Policy` 限制 script，要允許這個網頁的 inline script。
- 想換成別的介面，就用自己的 handler 回傳它的 HTML。

## 安全預設

- 每個請求的 body 上限 1 MiB，超過回 413。步驟與 handler 要在 30 秒內回應，否則回 503。用 `createApp` 或個別路由的 `maxBodyBytes`、`timeoutMs` 調整。
- 逾時只中止 `c.signal`，沒有使用它的程式仍會跑完。開始回應之後不計時。
- 回應預設帶 `X-Content-Type-Options: nosniff`。
- adapter 拒絕不合法的 `Host`。
- 沒有 `cors()` 時，其他網站的前端讀不到回應。用法見 [api.md](api.md#cors)。
- 串流回應多久沒有資料都不會被 adapter 斷線。前面的代理通常有自己的閒置逾時，長連線仍要定期送資料。
- 預設不採用 `X-Forwarded-*`。放在代理後面時用 `behindProxy`，見 [deployment.md](deployment.md#放在代理後面)。

部署相關的注意事項見 [deployment.md](deployment.md)。

## adapter 要做到的事

需要的型別和函式都在 `@soyts/core/host`。新的 adapter 要通過 `@soyts/conformance` 的全部案例。Workers 不能在測試的程序裡啟動，所以另外寫測試，用 `@soyts/conformance/worker` 的 `startWorker` 執行。

- `createServer` 支援 `hostname`、`logger`。
- 有常駐程序的平台用 `runOn` 提供 `run`。
- 還沒送完的回應不能因為閒置而斷線。`stop` 的 `signal` 中止時，切斷剩下的連線並結束。
- 不自己限制 body 大小，那由 app 的 `maxBodyBytes` 控制。
- 收到請求後呼叫 `serve(app, request, connection)`，不直接呼叫 `app.fetch`。`connection` 的三項都要寫出來，做不到的寫 `undefined`：
    - `clientAddress`：直接連線的位址。不讀 `X-Forwarded-For`，那由 `behindProxy` 處理。
    - `shutdown`：在 `stop` 被呼叫時中止的 signal，SSE 和 WebSocket 才會立刻結束。
    - `upgrade`：帶有 `Upgrade: websocket` 的請求才提供，連線實作 `Transport`。單則訊息至少接受 `maxSocketBytes`，並自己偵測已經斷線的用戶端。平台在斷線後會停止程式時，等 `Receiver.finished`。
- 不合法的 `Host` 回 400，`Request` 不支援的方法回 501。
- app 丟出的錯誤回 500 且不含細節。用戶端中斷造成的不記成伺服器錯誤。
- 送出回應時發現串流出錯，先用 `isLogged(error)` 確認 `createApp` 還沒有記錄，再寫進 `logger`。
- `conformance` 的隨機測試送畸形的原始請求，檢查不論輸入如何都要成立的事：沒有 5xx（501、505 除外）、body 不會被當成另一個請求、`Host` 不影響路徑、伺服器持續可用。`FUZZ_RUNS` 加大次數，`FUZZ_SEED` 重現失敗。

兩個 adapter 對請求行的寬鬆程度不同。Bun 在交給 adapter 之前就改寫了網址，所以下列寫法 Node 回 400，Bun 會放行。前面的代理若依路徑做存取控制，要讓代理拒絕它們：

| 請求行 | Bun 上 app 看到的 |
|---|---|
| 反斜線 `/a\b` | 當成 `/` |
| 完整網址 `http://evil.test/admin` | `/admin`，主機改用 `Host` |
| 非 ASCII 的位元組 | 照 UTF-8 解讀，不合法的位元組變成 `U+FFFD` |

## 定時任務

- `Job` 是一般物件，放進 `Service` 的 `jobs`，由 `run` 在目前的程序裡執行。時間由 `croner` 計算，各運行時行為一致。
- cron 是 5 個欄位或 `@daily` 這類別名，時區預設 UTC。寫錯的設定和重複的名稱在啟動任何元件之前就報錯。
- 不重疊執行、不補跑、失敗不重試。失敗寫進 log。
- 開始服務後才排程。收到關閉訊號就不再觸發，包含 `shutdownDelayMs` 期間。
- 關閉時等執行中的 job。`shutdownTimeoutMs` 用掉四分之三時中止它的 `signal`，剩下的時間用來收尾和關閉 `parts`。不理會 `signal` 的 job 會用完期限，程序以代碼 1 結束。
- 測試時直接呼叫 `job.run(signal)`，用 `service.jobs` 確認啟用了哪些。要檢查 cron 寫法，用 `@soyts/core/host` 的 `createScheduler(service.jobs)`，寫錯會丟錯誤。
- **多個程序或機器會各自執行同一個 job。** 要只執行一次，由部署方式控制（只讓一個實例啟用排程器），或由 job 自己取鎖。
- Workers 沒有常駐程序，在平台的 cron 觸發裡直接呼叫 `job.run`，見 [workers.md](workers.md)。

## 之後可能新增

| 套件             | 何時新增                                    |
| ---------------- | ------------------------------------------- |
| `create-soyts`   | 要讓使用者一行指令建立專案時                |
| `@soyts/testing` | 測試輔助大到不適合放在 `core` 的 subpath 時 |

## 如何檢查

- `bun run check`：Biome 禁止 `core` 匯入 Node.js 模組，`scripts/check-boundaries.ts` 檢查相依方向。
- `bun run typecheck`：`core` 以 `types: []` 編譯，用到 `Bun` 或 `process` 會失敗。
- `core/test/router/`：路由比對、路徑正規化、稽核的行為和 Dafny 規格逐一比對（`fast-check`，`RUNS` 可加大）。
- `sh scripts/verify-spec.sh`：驗證規格，需要 Dafny 4.11。改了規格後用 `sh scripts/build-oracle.sh` 重新產生測試用的標準答案。CI 會檢查兩者一致。

## `soyts` 指令

```
soyts build <entry> [--outfile <path>] [--openapi <entry>]
soyts dev <entry> [--openapi <entry>]
soyts openapi <entry> [--check]
soyts --help | --version
```

`dev` 是 `bun --watch --check` 的包裝：

- 存檔時舊程序先收到 `SIGTERM`，走平順關閉後才啟動新的。
- 型別錯誤時服務不會執行，修好後自動啟動。
- 只支援 Bun。Node 進入點用 `node --watch`。
- **`dev` 會讀 `.env`，AOT 執行檔不會。**
- 動態載入的問題要到 `build` 才會擋下。

`build` 沒有 `--target`：AOT 不能跨平台編譯，Linux 執行檔要在 Linux 上建置。

不包裝 `bun test` 與 `bun check`，直接使用。

## `soyts build` 的限制

執行檔不可在執行期動態載入程式碼。遇到下列情況時 Bun 只給警告，`soyts build` 把它們視為錯誤，並刪掉已寫出的執行檔。相依套件裡的程式碼也適用。

- `TS100064`：`import()` 或 `require()` 的路徑不是常數。
- `TS100082`：建置期無法判斷 `new Worker()` 從哪個檔案啟動。
