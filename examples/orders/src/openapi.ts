// 產生 openapi.json 時才執行，不進執行檔。
import { openapi } from "@soyts/core/openapi";
import { toJsonSchema } from "@valibot/to-json-schema";
import type * as v from "valibot";
import { createOrdersApp } from "./app.ts";
import { memoryDatabase } from "./db.ts";
import { createTokens } from "./token.ts";

// 只讀取路由，不會處理請求，所以相依用假的就好。
const app = createOrdersApp({
  db: memoryDatabase([]),
  tokens: await createTokens("只用來產生文件"),
  logger: console,
});

export default openapi(app, {
  info: { title: "Orders", version: "1.0.0" },
  // Valibot 沒有內建 JSON Schema 轉換。
  convert: (schema, direction) =>
    toJsonSchema(schema as v.GenericSchema, {
      typeMode: direction,
      target: "draft-2020-12",
      // JSON Schema 沒有檔案型別。這個寫法讓 Swagger UI 顯示選擇檔案的按鈕。
      overrideSchema: ({ valibotSchema }) =>
        valibotSchema.type === "file" ? { type: "string", format: "binary" } : undefined,
      overrideAction: ({ valibotAction, jsonSchema }) =>
        valibotAction.type === "max_size"
          ? {
              ...jsonSchema,
              maxLength: (valibotAction as v.MaxSizeAction<File, number, undefined>).requirement,
            }
          : undefined,
    }),
});
