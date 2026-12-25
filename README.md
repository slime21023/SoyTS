# SoyTS

以 TypeScript 撰寫的後端框架。用一般的函式和物件寫 app，在一個地方組裝，再編譯成 Bun 的單一執行檔，或直接在 Node.js 上執行。

目前是實驗試作，還沒有發佈到 npm，API 可能改變。

- **看得見的組裝。** 沒有目錄掃描、全域狀態或依賴注入容器，相依關係都寫在程式碼裡。
- **錯誤提早出現。** 步驟的順序寫錯、漏了需要的資料，編譯就失敗。
- **存取控制有稽核。** 路由可能繞過某個前綴的 guard 時，建立 app 就報錯。
- **容易測試。** 單一路由可以直接測試，不必登入或啟動伺服器。

## 開始

需要 Bun，版本見 `.bun-version`。在 repo 根目錄執行：

```sh
bun install
bun run build
cd examples/basic
bun run dev        # http://localhost:3000
```

## 寫一個 app

一個服務分成三個檔案。

`app.ts` 宣告路由並組裝，不碰特定平台：

```ts
import { createApp, HttpError, type Logger, requestLog, routes } from "@soyts/core";
import * as v from "valibot";

const { get, group, post } = routes();
const NewNote = v.object({ text: v.pipe(v.string(), v.minLength(1)) });

export function createNotesApp({ notes, logger }: { notes: Map<string, string>; logger: Logger }) {
  const noteRoutes = [
    post("/")
      .body(NewNote)
      .handle((c) => {
        const id = crypto.randomUUID();
        notes.set(id, c.body.text);
        return Response.json({ id }, { status: 201 });
      }),
    get("/:id").handle((c) => {
      const text = notes.get(c.params.id);
      if (text === undefined) throw new HttpError(404);
      return Response.json({ text });
    }),
  ];
  // group("/") 底下的每個請求都會記 log。
  return createApp([group("/", [requestLog({ logger })], [group("/notes", [], noteRoutes)])], {
    logger,
  });
}
```

`service.ts` 讀設定、建立元件：

```ts
import { type DefineService, validate } from "@soyts/core";
import * as v from "valibot";
import { createNotesApp } from "./app.ts";

const Config = v.object({ PORT: v.pipe(v.optional(v.string(), "3000"), v.transform(Number)) });

export const notesService = (async ({ env, logger }) => {
  const config = await validate(Config, env);
  return { app: createNotesApp({ notes: new Map(), logger }), port: config.PORT };
}) satisfies DefineService;
```

`main.ts` 選擇平台並啟動。在 Node.js 上改用 `@soyts/adapter-node`，其他檔案不變：

```ts
import { run } from "@soyts/adapter-bun";
import { notesService } from "./service.ts";

await run(notesService);
```

## 接著讀

| 想知道 | 文件 |
|---|---|
| 各部分怎麼分工、一個請求怎麼走 | [docs/architecture.md](docs/architecture.md) |
| 路由、驗證、guard、上傳、SSE、WebSocket、測試 | [docs/api.md](docs/api.md) |
| 設定、啟動、可觀測性、OpenAPI、定時任務、各套件的規則 | [docs/packages.md](docs/packages.md) |
| 容器、關閉、代理 | [docs/deployment.md](docs/deployment.md) |
| Cloudflare Workers（次要平台） | [docs/workers.md](docs/workers.md) |
| 目標與取捨 | [GOAL.md](GOAL.md) |

| 範例 | 內容 |
|---|---|
| [examples/basic](examples/basic) | 最小的完整服務，也編成容器映像 |
| [examples/orders](examples/orders) | 登入、權限、交易、OpenAPI、trace |
| [examples/chat](examples/chat) | WebSocket 聊天室 |

## 開發框架

```sh
bun run ci         # 格式、相依方向、建置、型別、測試
```

adapter-node 的測試需要 Node.js 24。
