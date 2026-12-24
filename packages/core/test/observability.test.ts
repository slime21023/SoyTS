import { expect, test } from "bun:test";
import {
  createApp,
  createJsonLogger,
  getRequestId,
  HttpError,
  type Logger,
  requestLog,
  routes,
  ValidationError,
} from "../src/index.ts";

const { get, group } = routes();

type Entry = { message: string; fields: Record<string, unknown> };

function memoryLogger() {
  const entries: Entry[] = [];
  const log = (message: string, fields: Record<string, unknown> = {}) =>
    void entries.push({ message, fields });
  const logger: Logger = { info: log, warn: log, error: log };
  return { entries, logger };
}

const shared = new Response(null, { status: 204 });

function setup() {
  const { entries, logger } = memoryLogger();
  const app = createApp(
    [
      group(
        "/",
        [requestLog({ logger })],
        [
          get("/users/:id").handle((c) => new Response(getRequestId(c.request))),
          get("/shared").handle(() => shared),
          get("/forbidden").handle(() => {
            throw new HttpError(403);
          }),
          get("/broken").handle(() => {
            throw new Error("boom");
          }),
        ],
      ),
    ],
    { logger },
  );
  const call = (path: string, init?: RequestInit) =>
    app.fetch(new Request(`http://localhost${path}`, init));
  return { call, entries };
}

test("handler、回應 header 和 log 拿到同一個請求 ID", async () => {
  const { call, entries } = setup();
  const response = await call("/users/42?token=secret");
  const id = response.headers.get("x-request-id");
  expect(id).toMatch(/^[0-9a-f-]{36}$/);
  expect(await response.text()).toBe(id ?? "");
  expect(entries[0]?.fields).toMatchObject({
    requestId: id,
    method: "GET",
    path: "/users/42",
    route: "/users/:id",
    status: 200,
  });
  expect(JSON.stringify(entries)).not.toContain("secret");
});

test("沿用格式正確的 X-Request-ID，其他的換新的", async () => {
  const { call } = setup();
  const send = async (value: string) =>
    (await call("/users/1", { headers: { "x-request-id": value } })).headers.get("x-request-id");
  expect(await send("trace-1.a:b_c")).toBe("trace-1.a:b_c");
  expect(await send("has space")).not.toBe("has space");
  expect(await send("a".repeat(129))).toHaveLength(36);
});

test("重複使用的 Response 不會共用請求 ID", async () => {
  const { call } = setup();
  const [a, b] = await Promise.all([call("/shared"), call("/shared")]);
  expect(a?.headers.get("x-request-id")).not.toBe(b?.headers.get("x-request-id"));
  expect(shared.headers.get("x-request-id")).toBeNull();
});

test("錯誤回應也有請求 ID，log 記下狀態碼", async () => {
  const { call, entries } = setup();
  for (const [path, status] of [
    ["/forbidden", 403],
    ["/broken?token=secret", 500],
    ["/nothing", 404],
  ] as const) {
    entries.length = 0;
    const response = await call(path);
    expect(response.status).toBe(status);
    expect(response.headers.get("x-request-id")).not.toBeNull();
    expect(entries.find((entry) => entry.message === "請求完成")?.fields.status).toBe(status);
    // 只有 5xx 另外寫錯誤 log，而且不含 query string。
    expect(entries).toHaveLength(status >= 500 ? 2 : 1);
    expect(entries.map((entry) => entry.fields.path).join()).not.toContain("secret");
  }
});

test("JSON logger 每筆一行，展開 Error", () => {
  const lines: string[] = [];
  const logger = createJsonLogger({ write: (line) => lines.push(line) });
  logger.error("失敗", {
    message: "想蓋掉 message",
    error: new Error("外層", { cause: new Error("內層") }),
    size: 10n,
  });

  expect(lines).toHaveLength(1);
  expect(lines[0]).not.toContain("\n");
  expect(JSON.parse(lines[0] ?? "")).toMatchObject({
    level: "error",
    message: "失敗",
    size: "10",
    error: { name: "Error", message: "外層", cause: { message: "內層" } },
  });
});

test("JSON logger 不輸出 ValidationError 的內容，序列化失敗也不丟錯誤", () => {
  const lines: string[] = [];
  const logger = createJsonLogger({ write: (line) => lines.push(line) });
  logger.error("設定錯誤", {
    error: new ValidationError([{ path: ["PASSWORD"], message: "收到 hunter2" }]),
  });
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  logger.info("循環", circular);

  expect(lines[0]).toContain("PASSWORD");
  expect(lines[0]).not.toContain("hunter2");
  expect(JSON.parse(lines[1] ?? "")).toMatchObject({ message: "循環", logError: "欄位無法序列化" });
});
