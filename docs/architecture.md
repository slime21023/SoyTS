# 架構

SoyTS 分成三塊：你寫的 app、`core`、adapter。`core` 不知道任何 adapter 的存在，所以換平台只改 `main.ts`。

```mermaid
flowchart TB
  subgraph app["你的 app"]
    main["main.ts<br/>選 adapter 並啟動"] --> service["service.ts<br/>讀設定、建立元件"] --> appts["app.ts<br/>宣告路由並組裝"]
  end
  subgraph core["@soyts/core：只用 Web 標準 API"]
    declare["宣告與組裝<br/>routes、group、createApp"] --> router["router<br/>比對路徑與稽核"]
    request["處理請求<br/>步驟、驗證、回應、錯誤"] --> router
    lifecycle["啟動與關閉<br/>元件、HTTP 服務、定時任務"]
  end
  adapter["adapter-bun、adapter-node<br/>接上平台"]
  main -->|run| adapter
  service -->|Service| core
  appts -->|createApp| core
  adapter --> core
```

箭頭表示「使用」。`adapter-workers` 是次要平台，沒有 `run`，直接接上 app，見 [workers.md](workers.md)。
其他套件都是選用或開發工具，見 [packages.md](packages.md)。

### `core` 的目錄

由底層到上層排列，只能匯入自己或更底層的目錄，`scripts/check-boundaries.ts` 會檢查。

| 目錄 | 內容 |
|---|---|
| `router/` | 比對路徑、正規化、稽核。有形式化規格，不匯入目錄以外的檔案 |
| `request/` | 執行步驟、錯誤、時限與大小上限、請求 ID |
| `steps/` | 內建的步驟：驗證、`cors`、`requestLog`，以及 `wrap` |
| `responses/` | `reply`、SSE、WebSocket |
| `app/` | 宣告路由、組裝（`assemble.ts`）、處理請求（`respond.ts`）、代理 |
| `service/` | 啟動與關閉、定時任務 |

根目錄的 `index.ts`、`host.ts`、`openapi.ts`、`testing.ts` 是對外的四個進入點。`index.ts` 給寫 app 的人，`host.ts` 給寫 adapter 的人。

## 五個概念

| 概念 | 說明 |
|---|---|
| 路由 | 一個方法和路徑對應一個 handler。宣告出來只是資料，放進 `createApp` 才生效 |
| 步驟 | handler 之前的工作。`.use` 決定能不能進來，`.wrap` 包住前後，`.body` 這類方法驗證輸入 |
| `group` | 某個前綴底下都要經過的步驟。有路由可能繞過它的 guard 時，建立 app 就報錯 |
| `Service` | 一般物件：app、port、要啟動和關閉的元件、定時任務 |
| `run` | 由 adapter 提供。依序啟動元件，收到訊號後反向關閉 |

## 一個請求怎麼走

```mermaid
flowchart TB
  a["1. adapter 轉成標準的 Request"] --> b["2. router 選出路由<br/>找不到時仍經過 group 的步驟，再回 404 或 405"]
  b --> c["3. 依序執行步驟<br/>先外層 group，再路由自己的"]
  c --> d["4. handler"]
  d --> e["5. 依 responses 過濾回應"]
  e --> f["6. 補上請求 ID 與安全 header，由 adapter 送出"]
  c & d & e -->|丟出錯誤| x["轉成 problem+json<br/>5xx 寫進 log"]
  x --> f
```

要拒絕請求時一律丟出錯誤，handler 不必自己組錯誤格式，也不必自己記 log。

## 啟動與關閉

1. `run` 呼叫 `service.ts` 的函式，取得 `Service`。設定錯誤在這裡就失敗。
2. 依 `parts` 的順序啟動元件，最後才啟動 HTTP 服務和定時任務。任一步失敗，已啟動的元件會先關閉，再以代碼 1 結束。
3. 收到 `SIGINT` 或 `SIGTERM` 後，等進行中的請求和 job 完成，再反向關閉元件。

細節見 [packages.md](packages.md#設定與啟動) 和 [deployment.md](deployment.md#關閉)。
