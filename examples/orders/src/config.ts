import * as v from "valibot";

export const ConfigSchema = v.object({
  PORT: v.pipe(
    v.optional(v.string(), "3001"),
    v.transform(Number),
    v.integer(),
    v.minValue(0),
    v.maxValue(65_535),
  ),
  /** 範例帶有固定的示範帳號，預設只接受本機連線。 */
  HOST: v.optional(v.string(), "127.0.0.1"),
  /** 前面有幾層自己的代理。0 代表直接對外，不採用 X-Forwarded-*。 */
  PROXY_HOPS: v.pipe(
    v.optional(v.string(), "0"),
    v.regex(/^\d+$/),
    v.transform(Number),
    v.integer(),
  ),
  /** 可以從瀏覽器呼叫的網站，用逗號分隔，例如 https://app.example.com。 */
  CORS_ORIGINS: v.pipe(
    v.optional(v.string(), ""),
    v.transform((list) =>
      list
        .split(",")
        .map((origin) => origin.trim())
        .filter(Boolean),
    ),
  ),
  /** 簽 token 用。省略時啟動時隨機產生，重啟後舊 token 失效。 */
  TOKEN_SECRET: v.optional(v.pipe(v.string(), v.minLength(32))),
  /** OTLP/HTTP 收集器的位址，例如 http://localhost:4318。省略時不送 trace 和指標。 */
  OTEL_EXPORTER_OTLP_ENDPOINT: v.optional(v.pipe(v.string(), v.url())),
  /** OpenAPI 文件的網址路徑。 */
  DOCS_PATH: v.optional(v.string(), "/openapi.json"),
  /** 文件網頁的網址路徑。 */
  DOCS_PAGE_PATH: v.optional(v.string(), "/docs"),
  DEMO_PASSWORD: v.optional(v.string(), "demo-password"),
});
