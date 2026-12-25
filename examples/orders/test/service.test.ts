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
  const page = await get({}, "/docs");
  expect(page.headers.get("content-type")).toStartWith("text/html");
  expect(await page.text()).toContain("<title>Orders</title>");
  expect((await get({ DOCS_PAGE_PATH: "/internal/docs" }, "/internal/docs")).status).toBe(200);
  const moved = { DOCS_PATH: "/internal/api.json" };
  expect((await get(moved, "/internal/api.json")).status).toBe(200);
  expect((await get(moved, "/openapi.json")).status).toBe(404);
  // The admin area needs sign-in. A document there would bypass the guard, so startup fails.
  await expect(get({ DOCS_PATH: "/admin/api.json" }, "/")).rejects.toThrow();
});

test("文件標明哪些路由需要登入", () => {
  const { paths, components } = document;
  expect(components.securitySchemes.bearer.scheme).toBe("bearer");
  expect(paths["/admin/orders"].get.security).toEqual([{ bearer: [] }]);
  expect(paths["/login"].post).not.toHaveProperty("security");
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

test("PROXY_HOPS 決定要不要採用代理轉送的位址", async () => {
  const logged = async (env: Record<string, string>) => {
    const addresses: unknown[] = [];
    const info = (_: string, fields?: Record<string, unknown>) =>
      void addresses.push(fields?.clientAddress);
    const { app } = await ordersService({ env, logger: { ...console, info } });
    const headers = { "x-forwarded-for": "6.6.6.6, 203.0.113.7" };
    await app.fetch(new Request("http://localhost/orders", { headers }));
    return addresses;
  };
  expect(await logged({})).toEqual([undefined]);
  expect(await logged({ PROXY_HOPS: "1" })).toEqual(["203.0.113.7"]);
});

test("設定錯誤", () => {
  expect(ordersService({ env: { PROXY_HOPS: "" }, logger: console })).rejects.toThrow("PROXY_HOPS");
  expect(ordersService({ env: { PORT: "x" }, logger: console })).rejects.toThrow("PORT");
});
