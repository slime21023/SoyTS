# router

路由的比對、正規化和稽核。這個目錄不匯入目錄以外的任何東西（`scripts/check-boundaries.ts` 會檢查），
使用者是 `app/` 的組裝和請求處理，還有測試工具 `send`。

## 實作與規格的對應

| 規格（`packages/core/spec/`） | 實作 |
|---|---|
| `Router.dfy` | `pattern.ts`、`trie.ts`、`matcher.ts` |
| `Path.dfy` | `path.ts` |
| `Zones.dfy` | `audit.ts` 的路由稽核（`audit`） |
| `Http.dfy` | `dispatch.ts`、`audit.ts` 的 group 重疊檢查（`auditScopes`） |

規格證明的是模型，不是 TypeScript。兩者靠 `test/router/` 的差異測試對齊。

## 改動時

1. 只改寫法、不改行為：跑 `bun test`，要和原本的標準答案一致。
2. 改行為：先改規格，跑 `sh scripts/verify-spec.sh` 的驗證，再用 `sh scripts/build-oracle.sh`
   重新產生 `test/router/oracle/generated.cjs`，和規格一起提交。
3. 加大隨機測試的次數：`RUNS=20000 bun test test/router`。
