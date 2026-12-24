# 用訂單服務檢驗 API 的發現

依影響大小排列。第 1 項和第 3 項已經在 `core` 修正，其他項目沒有修改 `core`。
第 1 項的程式碼是改成鏈式宣告之前的寫法。

## 1. handler 另外宣告時，步驟裡直接呼叫工廠會編譯失敗（已修正）

```ts
orders.post("/", [body(NewOrder), transaction], createOrder); // 失敗
orders.post("/", [newOrder, transaction], createOrder);       // 通過（const newOrder = body(NewOrder)）
orders.post("/", [body(NewOrder), transaction], (c) => createOrder(c)); // 通過
```

把 handler 寫成獨立函式是很常見的寫法，錯誤訊息（`No overload matches this call`）也看不出原因。
試過在 handler 參數型別加 `NoInfer`，沒有用。當時用「步驟先存成常數」繞過。

原因是整個步驟陣列要一次推導。路由改成鏈式宣告後每次只推導一步，
`post("/").body(NewOrder).wrap(transaction).handle(createOrder)` 直接通過。

## 2. guard 讀到的資料可能在交易前就過期

`[loadOwnOrder, transaction]` 先查訂單、後開交易，兩個同時的取消請求都會通過狀態檢查。
這裡在 commit 時再檢查一次。另一個寫法是 `[transaction, loadOwnOrder]`，讓 guard 用 `c.tx` 查詢，
但 `GET` 路由沒有 `tx`，要寫兩個版本。建議在 `docs/api.md` 寫明：guard 查到的資料用來決定能不能進來，
會改資料的規則要在交易裡再確認。

## 3. 啟動失敗時，卡住的 `stop` 讓 `startAll` 永遠不返回（已修正）

不是寫法問題，是 `core` 的 bug，由性質測試確認。清理現在有時限（預設 8 秒）。

## 4. 受保護前綴裡的公開路由要寫在 `group` 外面

`/admin/login` 不能寫在 `group("/admin", …)` 裡，要在外面寫完整路徑加 `bypasses`。
讀程式時，管理區的路由分散在兩處。

## 5. 拆檔要宣告 `c` 的型別

`type SignedIn = Context<Base, [ReturnType<typeof requireUserWith>]>`。寫一次就能共用，比預期好接受。

## 沒有造成問題的

- **重複列 guard：** 只有 `loadOwnOrder` 出現在兩條路由，不需要 `with()`。
- **工廠要建立一次：** `requireUser` 建立一次共用即可。這個範例沒有重疊的前綴，沒有遇到稽核錯誤。
- **交易與 4xx：** 範例都用丟出錯誤表示失敗，沒有誤 commit。這仍是要靠使用者記得的規則。
