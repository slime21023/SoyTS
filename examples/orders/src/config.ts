import * as v from "valibot";

export const ConfigSchema = v.object({
  PORT: v.pipe(
    v.optional(v.string(), "3001"),
    v.transform(Number),
    v.integer(),
    v.minValue(0),
    v.maxValue(65_535),
  ),
  /** The example has fixed demo accounts, so it accepts only local connections by default. */
  HOST: v.optional(v.string(), "127.0.0.1"),
  /**
   * How many of your own proxies are in front. With 0, clients connect directly and X-Forwarded-*
   * is ignored.
   */
  PROXY_HOPS: v.pipe(
    v.optional(v.string(), "0"),
    v.regex(/^\d+$/),
    v.transform(Number),
    v.integer(),
  ),
  /**
   * Websites that may call the API from a browser, separated by commas, such as
   * https://app.example.com.
   */
  CORS_ORIGINS: v.pipe(
    v.optional(v.string(), ""),
    v.transform((list) =>
      list
        .split(",")
        .map((origin) => origin.trim())
        .filter(Boolean),
    ),
  ),
  /**
   * Signs tokens. If it's missing, a random one is created at startup, and old tokens stop working
   * after a restart.
   */
  TOKEN_SECRET: v.optional(v.pipe(v.string(), v.minLength(32))),
  /**
   * Address of an OTLP/HTTP collector, such as http://localhost:4318. If it's missing, no traces or
   * metrics are sent.
   */
  OTEL_EXPORTER_OTLP_ENDPOINT: v.optional(v.pipe(v.string(), v.url())),
  /** URL path of the OpenAPI document. */
  DOCS_PATH: v.optional(v.string(), "/openapi.json"),
  /** URL path of the page that shows the document. */
  DOCS_PAGE_PATH: v.optional(v.string(), "/docs"),
  DEMO_PASSWORD: v.optional(v.string(), "demo-password"),
});
