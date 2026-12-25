import { expect, test } from "bun:test";
import {
  type CorsOptions,
  cors,
  createApp,
  HttpError,
  type Logger,
  requestLog,
  routes,
} from "../src/index.ts";

const { get, post, on, group } = routes();
const origin = "https://app.test";
const silent: Logger = { info() {}, warn() {}, error() {} };

function requireToken(c: { request: Request }) {
  if (!c.request.headers.has("authorization")) throw new HttpError(401);
}

function setup(options: Partial<CorsOptions> = {}) {
  const errors: unknown[] = [];
  const logger: Logger = { ...silent, error: (_, fields) => void errors.push(fields?.error) };
  const orders = [
    get("/").handle(() => new Response("ok")),
    post("/", { maxBodyBytes: 1 }).handle(async (c) => new Response(await c.request.text())),
    get("/broken").handle(() => {
      throw new Error("boom");
    }),
    get("/slow", { timeoutMs: 20 }).handle(() => new Promise<Response>(() => {})),
    get("/public").handle(
      () => new Response("ok", { headers: { "access-control-allow-origin": "*" } }),
    ),
    get("/vary").handle(() => new Response("ok", { headers: { vary: "Accept" } })),
    get("/nothing").handle(() => undefined as never),
  ];
  const app = createApp(
    [
      group(
        "/",
        [cors({ origins: [origin], ...options }), requestLog({ logger })],
        [group("/orders", [requireToken], orders)],
      ),
    ],
    { logger },
  );
  const call = async (path: string, headers: Record<string, string>, init: RequestInit = {}) =>
    await app.fetch(new Request(`http://localhost${path}`, { ...init, headers }));
  const preflight = (path: string, headers: Record<string, string> = {}) =>
    call(
      path,
      { origin, "access-control-request-method": "DELETE", ...headers },
      { method: "OPTIONS" },
    );
  return { call, preflight, errors };
}

const corsHeaders = (response: Response) =>
  Object.fromEntries(
    [...response.headers].filter(([name]) => name.startsWith("access-control-") || name === "vary"),
  );

test("a preflight skips guards and gets what it asks for", async () => {
  const { preflight } = setup();
  const response = await preflight("/orders", {
    "access-control-request-headers": "authorization",
  });
  expect(response.status).toBe(204);
  expect(corsHeaders(response)).toEqual({
    vary: "Origin",
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "DELETE",
    "access-control-allow-headers": "authorization",
    "access-control-max-age": "600",
  });
});

test("a preflight doesn't reveal whether a path exists", async () => {
  const { preflight } = setup();
  const [known, unknown] = [await preflight("/orders"), await preflight("/orders/a/b")];
  expect(unknown.status).toBe(known.status);
  expect(corsHeaders(unknown)).toEqual(corsHeaders(known));
});

test("an OPTIONS request that isn't a preflight goes through guards", async () => {
  const { call } = setup();
  const options = { method: "OPTIONS" };
  expect((await call("/orders", { origin }, options)).status).toBe(401);
  const request = { "access-control-request-method": "GET" };
  expect((await call("/orders", request, options)).status).toBe(401);
  const allowed = await call("/orders", { origin, authorization: "x" }, options);
  expect(allowed.headers.get("allow")).toBe("GET, HEAD, OPTIONS, POST");
});

test("successes and errors have CORS headers, and a 5xx is still logged", async () => {
  const { call, errors } = setup();
  const signedIn = { origin, authorization: "x" };
  const responses = [
    [401, await call("/orders", { origin })],
    [200, await call("/orders", signedIn)],
    [404, await call("/orders/a/b", signedIn)],
    [405, await call("/orders", signedIn, { method: "DELETE" })],
    [400, await call("//a", signedIn)],
    [413, await call("/orders", signedIn, { method: "POST", body: "12345" })],
    [500, await call("/orders/broken", signedIn)],
    [500, await call("/orders/nothing", signedIn)],
    [503, await call("/orders/slow", signedIn)],
  ] as const;
  for (const [status, response] of responses) {
    expect(response.status).toBe(status);
    expect(corsHeaders(response)).toEqual({
      vary: "Origin",
      "access-control-allow-origin": origin,
      "access-control-expose-headers": "x-request-id",
    });
  }
  expect(errors).toHaveLength(3);
});

test("an origin that isn't listed gets no CORS headers except Vary", async () => {
  const { call, preflight } = setup();
  for (const other of [
    "https://evil.test",
    "http://app.test",
    "https://app.test.evil.test",
    "null",
  ]) {
    expect(corsHeaders(await preflight("/orders", { origin: other }))).toEqual({ vary: "Origin" });
    const response = await call("/orders", { origin: other, authorization: "x" });
    expect(corsHeaders(response)).toEqual({ vary: "Origin" });
  }
  expect(corsHeaders(await call("/orders", { authorization: "x" }))).toEqual({ vary: "Origin" });
});

test("open to every website", async () => {
  const { call } = setup({ origins: "*" });
  expect(corsHeaders(await call("/orders", { origin, authorization: "x" }))).toEqual({
    "access-control-allow-origin": "*",
    "access-control-expose-headers": "x-request-id",
  });
});

test("options appear in the response", async () => {
  const { call, preflight } = setup({
    credentials: true,
    methods: ["GET", "POST"],
    headers: ["authorization"],
    exposeHeaders: [],
    maxAgeSeconds: 5,
  });
  expect(
    corsHeaders(await preflight("/orders", { "access-control-request-headers": "x-a" })),
  ).toEqual({
    vary: "Origin",
    "access-control-allow-origin": origin,
    "access-control-allow-credentials": "true",
    "access-control-allow-methods": "GET, POST",
    "access-control-allow-headers": "authorization",
    "access-control-max-age": "5",
  });
  expect(corsHeaders(await call("/orders", { origin }))).toEqual({
    vary: "Origin",
    "access-control-allow-origin": origin,
    "access-control-allow-credentials": "true",
  });
});

test("keeps what the handler set", async () => {
  const { call } = setup();
  const signedIn = { origin, authorization: "x" };
  expect(corsHeaders(await call("/orders/public", signedIn))).toEqual({
    "access-control-allow-origin": "*",
  });
  expect((await call("/orders/vary", signedIn)).headers.get("vary")).toBe("Accept, Origin");
});

test("invalid options throw at creation", () => {
  const invalid = [
    "https://app.test/",
    "https://app.test/path",
    "https://APP.test",
    "https://app.test:443",
    "https://*.app.test",
    "https://user@app.test",
    "app.test",
    "null",
    "*",
    "",
  ];
  for (const value of invalid) expect(() => cors({ origins: [value] })).toThrow(TypeError);
  expect(() => cors({ origins: origin as never })).toThrow("array");
  expect(() => cors({ origins: "*", credentials: true })).toThrow("credentials");
  expect(() => cors({ origins: "*", maxAgeSeconds: -1 })).toThrow(RangeError);
  cors({ origins: ["http://localhost:5173", "http://[::1]:3000", "capacitor://localhost"] });
});

test("createApp throws if cors is in the wrong place", () => {
  const step = cors({ origins: [origin] });
  const other = cors({ origins: "*" });
  const ok = () => new Response("ok");
  expect(() => createApp([get("/a").wrap(step).handle(ok)])).toThrow("cors of GET /a");
  expect(() => createApp([on("OPTIONS")("/a").wrap(step).handle(ok)])).toThrow("group");
  expect(() => createApp([group("/a", [requireToken, step], [])])).toThrow("before requireToken");
  expect(() => createApp([group("/", [requireToken], [group("/a", [step], [])])])).toThrow(
    "before requireToken",
  );
  expect(() => createApp([group("/", [step], [group("/a", [other], [])])])).toThrow("two cors");
  // Different prefixes can have different settings.
  createApp([group("/a", [step, requireToken], []), group("/b", [requestLog(), other], [])]);
});
