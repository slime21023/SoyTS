# 套件規劃

只有「相依的平台」或「發佈與安裝的對象」不同時，才拆成獨立套件。

| 套件                  | 內容                                      | 可用的 API       | 可相依的內部套件           |
| --------------------- | ----------------------------------------- | ---------------- | -------------------------- |
| `@soyts/core`         | interface、組裝、生命週期、設定、錯誤處理 | 只有 Web API     | 無（也沒有外部執行期相依） |
| `@soyts/adapter-bun`  | 在 Bun 上啟動 app                         | Web API、Bun     | `core`                     |
| `@soyts/adapter-node` | 在 Node.js 上啟動 app                     | Web API、Node.js | `core`                     |
| `@soyts/cli`          | 建置指令（`soyts build`）                 | Bun              | 無                         |
| `examples/basic`      | 組裝範例，兼作執行檔的整合測試            |                  | 全部                       |

## 規則

- `core` 不知道任何 adapter 或 CLI 的存在。
- adapter 之間不互相相依。共用的程式碼若只用 Web API，放進 `core`。
- CLI 是開發工具，不進入 app 的執行檔，所以不與 `core`、adapter 綁在一起。
- 設定、log、排程等功能先放在 `core`，需要分開匯入時用 subpath export，不另開套件。
- Workers 等 WinterTC 環境可以直接使用 `App.fetch`，有平台專屬需求時才新增 adapter。

## 之後可能新增

| 套件             | 何時新增                                    |
| ---------------- | ------------------------------------------- |
| `create-soyts`   | 要讓使用者一行指令建立專案時                |
| `@soyts/testing` | 測試輔助大到不適合放在 `core` 的 subpath 時 |

## 如何檢查

- `bun run check`：Biome 禁止 `core` 匯入 Node.js 模組，`scripts/check-boundaries.ts` 檢查相依方向。
- `bun run typecheck`：`core` 以 `types: []` 編譯，用到 `Bun` 或 `process` 會失敗。

## `soyts build` 的限制

執行檔不可在執行期動態載入程式碼。遇到下列情況時 Bun 只給警告，`soyts build` 把它們視為錯誤，並刪掉已寫出的執行檔。相依套件裡的程式碼也適用。

- `TS100064`：`import()` 或 `require()` 的路徑不是常數。
- `TS100082`：建置期無法判斷 `new Worker()` 從哪個檔案啟動。
