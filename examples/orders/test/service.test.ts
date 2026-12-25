import { expect, test } from "bun:test";
import document from "../src/openapi.json" with { type: "json" };
import { ordersService } from "../src/service.ts";

test("整個服務不必啟動程序就能測", async () => {
  const { app, port, parts } = await ordersService({ env: { PORT: "0" }, logger: console });
  expect(port).toBe(0);
  expect(parts).toEqual([]);
  const response = await app.fetch(new Request("http://localhost/orders"));
  expect(response.status).toBe(401);
});
test("OpenAPI 文件的路徑由設定決定", async () => {
  const get = async (env: Record<string, string>, path: string) => {
    const { app } = await ordersService({ env, logger: console });
    return await app.fetch(new Request(`http://localhost${path}`));
  };
  expect(await (await get({}, "/openapi.json")).json()).toEqual(document);
  const moved = { DOCS_PATH: "/internal/api.json" };
  expect((await get(moved, "/internal/api.json")).status).toBe(200);
  expect((await get(moved, "/openapi.json")).status).toBe(404);
  // 管理區需要登入，放在那裡會繞過 guard，所以啟動時就報錯。
  await expect(get({ DOCS_PATH: "/admin/api.json" }, "/")).rejects.toThrow();
});

test("CORS_ORIGINS 的網站可以從瀏覽器呼叫", async () => {
  const env = { CORS_ORIGINS: "https://a.test, https://b.test" };
  const { app } = await ordersService({ env, logger: console });
  const preflight = async (origin: string) => {
    const headers = { origin, "access-control-request-method": "GET" };
    const request = new Request("http://localhost/orders", { method: "OPTIONS", headers });
    return (await app.fetch(request)).headers.get("access-control-allow-origin");
  };
  expect(await preflight("https://b.test")).toBe("https://b.test");
  expect(await preflight("https://c.test")).toBeNull();
  const invalid = ordersService({ env: { CORS_ORIGINS: "a.test" }, logger: console });
  await expect(invalid).rejects.toThrow("a.test");
});

test("設定錯誤", () => {
  expect(ordersService({ env: { PORT: "x" }, logger: console })).rejects.toThrow("PORT");
});
