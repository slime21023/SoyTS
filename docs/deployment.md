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

**`shutdownDelayMs + shutdownTimeoutMs` 要比平台強制終止的期限短。** `docker stop` 預設 10 秒，Kubernetes 的 `terminationGracePeriodSeconds` 預設 30 秒。

Kubernetes 移除流量是非同步的，收到 `SIGTERM` 時可能還有請求送進來。滾動更新要避免掉請求，就把 `shutdownDelayMs` 設成幾秒。範例用 `SHUTDOWN_DELAY_MS` 控制。

## 定時任務

每個啟用排程器的副本都會執行一次。

- 範例用 `RUN_JOBS=false` 關閉排程器。建議另外部署一個單一副本跑排程，其他副本關閉。
- 即使只有一個副本，滾動更新時新舊兩個也可能同時執行。**不能重複的工作要由 job 自己取鎖。**

## 健康檢查

用一般的路由即可，範例是 `GET /health`。

## 其他

- 放在 TLS 代理後面時 `request.url` 是 `http`，`X-Forwarded-*` 目前不處理。
- 記憶體內的狀態各副本不共用。
