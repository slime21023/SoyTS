/**
 * 對 adapter 送隨機產生的畸形原始請求。不預測每個請求該得到什麼，只檢查
 * 不論輸入多亂都必須成立的規則。FUZZ_RUNS 可加大次數，FUZZ_SEED 可重現。
 */
import assert from "node:assert/strict";
import { connect } from "node:net";
import { type App, createApp, type Logger, routes } from "@soyts/core";
import type { Server } from "@soyts/core/host";
import * as fc from "fast-check";
import type { Case, CreateServer } from "./index.ts";

const runs = Number(process.env.FUZZ_RUNS ?? 400);
const seed = process.env.FUZZ_SEED === undefined ? undefined : Number(process.env.FUZZ_SEED);
// 超過這個時間沒有任何回應就放棄。框架不完整的請求本來就可能沒有回應，不必久等。
const patience = 1000;
const incompletePatience = 200;

interface Raw {
  method: string;
  target: string;
  version: string;
  hosts: string[];
  headers: string[];
  body: string;
  /** 請求的框架是完整的，伺服器沒有理由等下去。 */
  complete: boolean;
}

const pick = <T>(...values: T[]) => fc.constantFrom(...values);
/** 合法值出現得夠多，請求才走得到 app。 */
const mostly = (good: fc.Arbitrary<string>, bad: fc.Arbitrary<string>) =>
  fc.oneof({ weight: 8, arbitrary: good }, { weight: 1, arbitrary: bad });
const join = (pieces: fc.Arbitrary<string>, max: number) =>
  fc.array(pieces, { maxLength: max }).map((list) => list.join(""));
/** 任意的單一位元組，不含換行。 */
const byte = fc
  .nat(255)
  .filter((n) => n !== 10 && n !== 13)
  .map((n) => String.fromCharCode(n));

const method = mostly(
  pick("GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"),
  fc.oneof(pick("TRACE", "CONNECT", "TRACK", "get", "FOO", "", "G T"), join(byte, 8)),
);

const piece = pick(
  "a",
  "admin",
  "/",
  "//",
  ".",
  "..",
  "\\",
  "%2e",
  "%2F",
  "%61",
  "%00",
  "%zz",
  "%",
  "?",
  "#",
  ";",
  "=",
  "&",
  "@",
  ":",
  " ",
  "\t",
  "é",
  "\x00",
  "http://evil.test",
);
const target = mostly(
  join(piece, 6).map((tail) => `/${tail}`),
  fc.oneof(
    join(piece, 6),
    pick("*", "http://evil.test/admin", "//evil.test/admin", "evil.test:443"),
    fc.nat(3).map((n) => `/${"a".repeat(8000 * (n + 1))}`),
    join(byte, 12).map((tail) => `/${tail}`),
  ),
);

const host = mostly(
  pick("localhost", "example.com:8080", "[::1]:80"),
  fc.oneof(
    pick("", "x/admin#", "x/admin?", "a@b", "a b", "x:99999", "x:", "[", "[::1", "x\\admin", "%61"),
    join(piece, 4).map((tail) => `x${tail}`),
    join(byte, 10),
  ),
);
const hosts = fc.oneof(
  { weight: 8, arbitrary: host.map((value) => [value]) },
  { weight: 1, arbitrary: fc.constant<string[]>([]) },
  { weight: 1, arbitrary: fc.array(host, { minLength: 2, maxLength: 3 }) },
);

const extraHeader = fc.oneof(
  pick(
    "x-a: 1",
    "x-forwarded-host: evil.test",
    "content-type: application/json",
    "expect: 100-continue",
    "expect: something",
    "upgrade: websocket",
    "range: bytes=0-",
    "no-colon",
    ": empty-name",
    "bad name: 1",
    " folded: 1",
    "x-nul: a\x00b",
  ),
  join(byte, 30).map((value) => `x-bytes: ${value}`),
  fc.nat(3).map((n) => `x-long: ${"a".repeat(8000 * (n + 1))}`),
  fc.constant(Array.from({ length: 300 }, (_, i) => `x-${i}: 1`).join("\r\n")),
);

// body 裡藏一個請求。框架解讀錯誤時，它會被當成下一個請求。
const hidden = "GET /smuggled HTTP/1.1\r\nHost: localhost\r\n\r\n";
const payload = fc.oneof(pick("", "a", "soy", hidden), join(byte, 40));

const framing = fc.oneof(
  // 正確的 Content-Length
  payload.map((body) => ({
    headers: [`content-length: ${Buffer.byteLength(body, "latin1")}`],
    body,
    complete: true,
  })),
  // 正確的 chunked
  payload.map((body) => ({
    headers: ["transfer-encoding: chunked"],
    body: `${body ? `${Buffer.byteLength(body, "latin1").toString(16)}\r\n${body}\r\n` : ""}0\r\n\r\n`,
    complete: true,
  })),
  // 互相矛盾或寫壞的框架
  fc.record({
    headers: fc.array(
      pick(
        "content-length: 0",
        "content-length: 3",
        "content-length: 100",
        "content-length: -1",
        "content-length: 1e3",
        "content-length: 99999999999999999999",
        "content-length: 3, 4",
        "transfer-encoding: chunked",
        "transfer-encoding: gzip",
        "transfer-encoding: chunked, chunked",
        "Transfer-Encoding : chunked",
      ),
      { minLength: 1, maxLength: 3 },
    ),
    body: fc.oneof(
      payload,
      payload.map((body) => `0\r\n\r\n${body}`),
      pick("zz\r\nabc\r\n0\r\n\r\n", "-1\r\n", "ffffffffffffffff\r\n", "3\r\nabcdef\r\n0\r\n\r\n"),
    ),
    complete: fc.constant(false),
  }),
);

const rawRequest: fc.Arbitrary<Raw> = fc
  .record({
    method,
    target,
    version: mostly(pick("HTTP/1.1"), pick("HTTP/1.0", "HTTP/2.0", "HTTP/9.9", "HTP/1.1", "")),
    hosts,
    extra: fc.oneof(
      { weight: 2, arbitrary: fc.constant<string[]>([]) },
      { weight: 1, arbitrary: fc.array(extraHeader, { minLength: 1, maxLength: 2 }) },
    ),
    framing,
  })
  .map(({ extra, framing, ...line }) => ({
    ...line,
    headers: [...framing.headers, ...extra],
    body: framing.body,
    complete: framing.complete,
  }));

const serialize = (raw: Raw, id: number) =>
  [
    `${raw.method} ${raw.target} ${raw.version}`,
    ...raw.hosts.map((value) => `Host: ${value}`),
    "Connection: close",
    // 用來認出 app 收到的是哪一個請求。
    `x-fuzz: ${id}`,
    ...raw.headers,
    "",
    raw.body,
  ].join("\r\n");

/** 回傳伺服器送回的內容。closed 是伺服器自己關閉了連線。 */
function send(
  server: Server,
  text: string,
  wait = patience,
): Promise<{ data: string; closed: boolean }> {
  return new Promise((resolve) => {
    const socket = connect(Number(server.url.port), "localhost", () =>
      socket.write(Buffer.from(text, "latin1")),
    );
    let data = "";
    const done = (closed: boolean) => {
      clearTimeout(timer);
      socket.destroy();
      resolve({ data, closed });
    };
    const timer = setTimeout(done, wait, false);
    socket.on("data", (chunk) => {
      data += chunk.toString("latin1");
    });
    // 伺服器可能在我們還沒寫完時就重置連線。
    socket.on("error", () => done(true));
    socket.on("close", () => done(true));
  });
}

/** app 應該看到的路徑。非 ASCII 的位元組有的運行時拒絕，放行的話照 UTF-8 解讀。 */
function expectedPath(target: string): string {
  return new URL(`http://x${Buffer.from(target, "latin1").toString("utf8")}`).pathname;
}

interface Seen {
  id: string | null;
  url: string;
}

async function fuzz(createServer: CreateServer, kind: "app" | "createApp"): Promise<void> {
  const seen: Seen[] = [];
  const errors: unknown[] = [];
  const logger: Logger = {
    info() {},
    warn() {},
    error: (message, fields) => void errors.push([message, fields]),
  };
  const echo = async (request: Request) => {
    seen.push({ id: request.headers.get("x-fuzz"), url: request.url });
    return new Response(await request.arrayBuffer());
  };
  const app: App =
    kind === "app"
      ? { fetch: echo }
      : createApp(
          ["/", "/*rest"].flatMap((path) =>
            ["GET", "POST", "PUT", "PATCH", "DELETE"].map((method) =>
              routes()
                .on(method)(path)
                .handle((c) => echo(c.request)),
            ),
          ),
          { logger },
        );
  const server = createServer(app, { port: 0, logger });
  await server.start();
  let id = 0;
  const count = { sent: 0, reached: 0 };
  try {
    await fc.assert(
      fc.asyncProperty(rawRequest, async (raw) => {
        seen.length = 0;
        errors.length = 0;
        const current = String(++id);
        const { data, closed } = await send(
          server,
          serialize(raw, id),
          raw.complete ? patience : incompletePatience,
        );

        if (data !== "") {
          const status = /^HTTP\/1\.[01] (\d{3})/.exec(data)?.[1];
          assert.ok(status, `回應不是 HTTP：${JSON.stringify(data.slice(0, 80))}`);
          // 501 是不支援的方法，505 是不支援的版本。
          assert.ok(
            Number(status) < 500 || status === "501" || status === "505",
            `狀態碼 ${status}`,
          );
        }
        if (raw.complete) assert.ok(data !== "" || closed, "完整的請求沒有得到回應");
        assert.deepEqual(errors, [], "壞掉的請求不該被記成伺服器錯誤");

        assert.ok(!seen.some((call) => call.url.endsWith("/smuggled")), "body 被當成另一個請求");
        const calls = seen.filter((call) => call.id === current);
        assert.ok(calls.length <= 1, `一個請求讓 app 執行了 ${calls.length} 次`);
        count.sent++;
        const [call] = calls;
        if (call) {
          count.reached++;
          const url = new URL(call.url);
          assert.equal(url.protocol, "http:");
          // app 看到的路徑只能由請求行決定，Host 不能影響它。
          // 完整網址形式（http://主機/路徑）Node 拒絕，Bun 用自己的規則取路徑，不比對。
          if (raw.target.startsWith("/")) {
            assert.equal(url.pathname, expectedPath(raw.target), "路徑被改變");
          }
          assert.equal(url.username + url.password, "");
        }

        const health = await send(
          server,
          "GET /health HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n",
        );
        assert.equal(health.data.slice(9, 12), "200", "伺服器不再正常回應");
      }),
      { numRuns: runs, ...(seed === undefined ? {} : { seed }) },
    );
    // 大多在解析階段就被擋掉的話，這個測試等於沒測到東西。
    assert.ok(
      count.reached > count.sent / 20,
      `到達 app 的請求太少：${count.reached}/${count.sent}`,
    );
    if (process.env.FUZZ_RUNS !== undefined)
      console.log(`到達 app：${count.reached}/${count.sent}`);
  } finally {
    await server.stop(AbortSignal.timeout(2000));
  }
}

export const fuzzCases: readonly Case[] = [
  {
    name: "隨機的畸形請求不破壞基本保證",
    timeoutMs: 60_000,
    run: (createServer) => fuzz(createServer, "app"),
  },
  {
    name: "隨機的畸形請求經過 createApp 也一樣",
    timeoutMs: 60_000,
    run: (createServer) => fuzz(createServer, "createApp"),
  },
];
