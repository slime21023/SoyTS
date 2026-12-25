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
- 即使只有一個副本，滾動更新時新舊兩個也可能同時執行。**不能重複的工作要由 job 自己確認這個時間點還沒有人做過。**

只取鎖不夠。各副本觸發的時間差幾毫秒，工作很短時，前一個已經放開鎖，下一個又會再做一次。要在共用的儲存空間記下時間點，搶到的才執行。以 SQL 為例，`(job, slot)` 是主鍵：

```ts
async run() {
  const slot = new Date(Math.floor(Date.now() / 60_000) * 60_000); // cron 最小單位是分鐘
  const claimed = await db.query(
    "INSERT INTO job_runs (job, slot) VALUES ('daily-report', $1) ON CONFLICT DO NOTHING",
    [slot],
  );
  if (claimed.rowCount === 1) await sendReport();
}
```

搶到之後才失敗的工作不會由其他副本補做。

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

## 健康檢查

用一般的路由即可，範例是 `GET /health`。

## 其他

- 記憶體內的狀態各副本不共用。
- 次要平台 Cloudflare Workers 的說明在 [workers.md](workers.md)。
