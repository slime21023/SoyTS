# 部署

主要目標是容器平台：一個容器跑一個程序，要擴充就增加副本數。框架不做多程序管理。

## 建置映像

`examples/basic/Dockerfile` 可以直接參考。在 repo 根目錄執行：

```sh
docker build -f examples/basic/Dockerfile -t soyts-example .
```

- 建置階段編出 AOT 執行檔，執行階段只放執行檔。
- `ENTRYPOINT` 要用 exec 形式。經過 shell 啟動的話，程序收不到 `SIGTERM`。
- 設定用真正的環境變數提供，AOT 執行檔不讀 `.env`。

## 關閉

| 設定 | 預設 | 說明 |
|---|---|---|
| `shutdownDelayMs` | 0 | 收到訊號後先繼續服務這麼久 |
| `shutdownTimeoutMs` | 8000 | 之後關閉元件的期限 |

這些是 `service.ts` 回傳的欄位。

WebSocket 在開始關閉時以 1001 結束，用 `events` 回應的 SSE 也立刻結束。`EventSource` 會自動重新連線到其他副本，WebSocket 要由前端自己重連。其他不會自己結束的串流會讓關閉等到 `shutdownTimeoutMs` 的四分之三（預設 6 秒），然後被切斷。

**`shutdownDelayMs + shutdownTimeoutMs` 要比平台強制終止的期限短。** `docker stop` 預設 10 秒，Kubernetes 的 `terminationGracePeriodSeconds` 預設 30 秒。

Kubernetes 移除流量是非同步的，收到 `SIGTERM` 時可能還有請求送進來。滾動更新要避免掉請求，就把 `shutdownDelayMs` 設成幾秒。範例用 `SHUTDOWN_DELAY_MS` 控制。

## 定時任務

每個啟用排程器的副本都會執行一次。

- 範例用 `RUN_JOBS=false` 關閉排程器。建議另外部署一個單一副本跑排程，其他副本關閉。
- 即使只有一個副本，滾動更新時新舊兩個也可能同時執行。**不能重複的工作要由 job 自己取鎖。**

## 放在代理後面

TLS 代理、負載平衡器或 CDN 後面的服務，直接看到的是代理的位址和 `http`。在 `service.ts` 用 `behindProxy` 還原：

```ts
app: behindProxy(createMyApp(deps), { hops: config.PROXY_HOPS }),
```

`hops` 是請求經過幾層自己的代理，例如 CDN → Ingress → 服務是 2。每一層都要算，但不改 `X-Forwarded-For` 的 TCP 負載平衡器不算。0 代表沒有代理，等於沒有包。

| header | 用途 |
|---|---|
| `X-Forwarded-For` | 從右邊數來第 `hops` 個是 `c.clientAddress`，更左邊的可能是偽造的 |
| `X-Forwarded-Proto` | `request.url` 的協定，只接受單一的 `http` 或 `https` |

- **外部不能繞過代理直接連線。** 否則位址和協定都能偽造，要用防火牆或網路政策擋下。
- **`hops` 設得比實際多時，位址可能被偽造；設得比實際少時，會拿到代理的位址。** 部署後從外部送一個請求，確認 log 的 `clientAddress`。
- 每個入口的代理層數要相同。項目不足或不是 IP 時，兩個 header 都不採用，例如平台直接呼叫的健康檢查。
- 每層代理都要把來源加進 `X-Forwarded-For`，最外層要覆寫 `X-Forwarded-Proto`，內層要原樣傳遞。
- WebSocket 的代理要轉送 `Upgrade` 和 `Connection` header，並保留 `Host`，否則同一個網站的網頁會被當成其他網站而拒絕。
- 不讀 `X-Forwarded-Host` 和 `Forwarded`。讓代理保留原本的 `Host`，nginx 要加 `proxy_set_header Host $host;`。

## Cloudflare Workers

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

### WebSocket 與 Durable Object

`socket` 路由可以直接使用，但和其他平台有兩點不同：

- **`c.socket.send` 不會等用戶端收下資料。** 平台不提供還有多少資料沒送出，大量傳送時要由用戶端回覆確認。
- **平台不能暫停接收。** 還沒處理的訊息超過 `maxMessageBytes` 的 4 倍時，以 1008 關閉連線。

**連線之間不能互相傳訊。** 聊天室這類功能要讓同一間的連線進入同一個 Durable Object，寫法見 `examples/chat`：

- Worker 的 `get` 路由檢查身分，再把請求轉給 Durable Object。Durable Object 裡是另一個 app，用 `socket` 完成連線。
- 身分用 header 傳給 Durable Object，每次都要覆寫，用戶端才不能偽造。
- 部署新版本時連線會中斷，不會收到 1001，由前端重連。
- 有連線時 Durable Object 會一直留在記憶體並計費。不使用平台的 WebSocket 休眠功能，因為休眠會清掉執行到一半的 handler。

斷線後 `finally` 裡的收尾可以等待，但平台最多給 30 秒。

## 健康檢查

用一般的路由即可，範例是 `GET /health`。

## 其他

- 記憶體內的狀態各副本不共用。
