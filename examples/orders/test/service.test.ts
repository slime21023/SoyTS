import { expect, test } from "bun:test";
import { ordersService } from "../src/service.ts";

test("整個服務不必啟動程序就能測", async () => {
  const { app, port, parts } = await ordersService({ env: { PORT: "0" }, logger: console });
  expect(port).toBe(0);
  expect(parts).toEqual([]);
  const response = await app.fetch(new Request("http://localhost/orders"));
  expect(response.status).toBe(401);
});
test("設定錯誤", () => {
  expect(ordersService({ env: { PORT: "x" }, logger: console })).rejects.toThrow("PORT");
});
