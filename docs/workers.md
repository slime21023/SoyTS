# Cloudflare Workers

Workers 是次要平台：維持可以執行，但不為它增加功能。主要平台是 Bun 與 Node.js，見 [deployment.md](deployment.md)。

`examples/basic` 的 `src/main.workers.ts` 和 `wrangler.jsonc` 可以直接參考。`service.ts` 和 `app.ts` 與其他平台共用，用 `@soyts/adapter-workers` 的 `createFetch(app)` 接上平台，不需要 `nodejs_compat`。

```sh
cd examples/basic
bun run dev:workers       # 本機執行
bunx wrangler deploy      # 部署到自己的帳號
```

和容器不同的地方：

- **`parts` 的 `start` 和 `stop` 不會執行。** 要連線的元件改用平台的 binding，或在請求裡建立連線。
- `Service` 的 `port`、`hostname` 和各種啟動、關閉期限都沒有作用。
- 記憶體內的狀態隨時可能消失，不同請求也不一定看到同一份。範例的計數器只用來示範。
- 定時任務由 `wrangler.jsonc` 的 `triggers.crons` 觸發，寫法要和 job 的 `cron` 完全相同。不支援 `timezone`，一律是 UTC。
- **Workers 的星期用 1 代表星期日，`croner` 用 0。** 兩邊都要執行的 job 用 `MON` 這類縮寫，不要用數字。
- 關閉定時任務要清空 `triggers.crons`。只設 `RUN_JOBS=false` 時，觸發會因為找不到 job 而失敗。
- 表單裡沒有選檔案的欄位是空字串，其他平台則沒有這個欄位。可以不選的檔案寫成 `v.union([v.file(), v.literal("")])`，再用 `v.optional` 包住。
- `wrangler dev` 會在 handler 回傳後讀掉剩下的請求 body，所以把 `c.request.body` 直接當成回應串流會斷線。在 `workerd` 直接執行沒有這個問題。

## WebSocket 與 Durable Object

`socket` 路由可以直接使用，但和其他平台有兩點不同：

- **`c.socket.send` 不會等用戶端收下資料。** 平台不提供還有多少資料沒送出，大量傳送時要由用戶端回覆確認。
- **平台不能暫停接收。** 還沒處理的訊息超過 `maxMessageBytes` 的 4 倍時，以 1008 關閉連線。

**連線之間不能互相傳訊。** 聊天室這類功能要讓同一間的連線進入同一個 Durable Object，裡面是另一個 app：

```ts
// Durable Object：同一間的連線都在這裡，可以互相傳訊
export class Room {
  readonly #fetch = createFetch(createApp([socket("/rooms/:id").handle((c) => { /* … */ })]));
  fetch(request: Request) {
    return this.#fetch(request);
  }
}

// Worker：檢查身分，再轉給 Durable Object
get("/rooms/:id", { hidden: true }).use(requireUser).handle((c) => {
  const headers = new Headers(c.request.headers);
  headers.set("x-user-id", c.user.id);
  return env.ROOMS.getByName(c.params.id).fetch(new Request(c.request, { headers }));
});
```

- 身分用 header 傳給 Durable Object，每次都要覆寫，用戶端才不能偽造。
- 每個名稱都會建立一個 Durable Object，所以要限制 `:id` 的格式。
- 部署新版本時連線會中斷，不會收到 1001，由前端重連。
- 有連線時 Durable Object 會一直留在記憶體並計費。不使用平台的 WebSocket 休眠功能，因為休眠會清掉執行到一半的 handler。

斷線後 `finally` 裡的收尾可以等待，但平台最多給 30 秒。
