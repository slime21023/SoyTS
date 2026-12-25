import { behindProxy, type DefineService, validate } from "@soyts/core";
import { createOrdersApp } from "./app.ts";
import { ConfigSchema } from "./config.ts";
import { memoryDatabase } from "./db.ts";
import document from "./openapi.json" with { type: "json" };
import { exportTelemetry } from "./telemetry.ts";
import { createTokens, hashPassword } from "./token.ts";

export const ordersService = (async ({ env, logger }) => {
  const config = await validate(ConfigSchema, env);
  const passwordHash = await hashPassword(config.DEMO_PASSWORD);
  const db = memoryDatabase([
    { id: "u1", name: "ann", role: "user", passwordHash },
    { id: "u2", name: "bob", role: "user", passwordHash },
    { id: "u3", name: "root", role: "admin", passwordHash },
  ]);
  const tokens = await createTokens(
    config.TOKEN_SECRET ?? crypto.randomUUID() + crypto.randomUUID(),
  );
  const endpoint = config.OTEL_EXPORTER_OTLP_ENDPOINT;
  const app = createOrdersApp({
    db,
    tokens,
    logger,
    corsOrigins: config.CORS_ORIGINS,
    docs: { path: config.DOCS_PATH, pagePath: config.DOCS_PAGE_PATH, document },
  });
  return {
    app: behindProxy(app, { hops: config.PROXY_HOPS }),
    port: config.PORT,
    hostname: config.HOST,
    parts: endpoint === undefined ? [] : [exportTelemetry(endpoint, logger)],
  };
}) satisfies DefineService;
