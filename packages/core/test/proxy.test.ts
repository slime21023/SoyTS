import { expect, test } from "bun:test";
import { noConnection } from "../src/app/connection.ts";
import { serve } from "../src/host.ts";
import { behindProxy, createApp, routes } from "../src/index.ts";

const { on } = routes();
const app = createApp([
  on("GET")("/*path").handle((c) => Response.json([c.clientAddress, c.request.url])),
  on("POST")("/*path").handle(async (c) => new Response(await c.request.text())),
]);

/** The direct connection always comes from 10.0.0.1. */
async function call(hops: number, headers: Record<string, string>, url = "http://api.test/a") {
  const request = new Request(url, { headers });
  const connection = { ...noConnection, clientAddress: "10.0.0.1" };
  const response = await serve(behindProxy(app, { hops }), request, connection);
  return (await response.json()) as [string, string];
}
const addressOf = async (hops: number, value: string) =>
  (await call(hops, { "x-forwarded-for": value }))[0];

test("the client is entry number hops from the right, and entries further left are ignored", async () => {
  expect(await addressOf(1, "203.0.113.7")).toBe("203.0.113.7");
  expect(await addressOf(1, "6.6.6.6, 203.0.113.7")).toBe("203.0.113.7");
  expect(await addressOf(2, "6.6.6.6,203.0.113.7 , 10.0.0.2")).toBe("203.0.113.7");
});

test("accepts IPv6 and addresses with a port", async () => {
  expect(await addressOf(1, "2001:db8::1")).toBe("2001:db8::1");
  expect(await addressOf(1, "[2001:db8::1]")).toBe("2001:db8::1");
  expect(await addressOf(1, "[2001:db8::1]:4711")).toBe("2001:db8::1");
  expect(await addressOf(1, "203.0.113.7:4711")).toBe("203.0.113.7");
  expect(await addressOf(1, "::ffff:203.0.113.7")).toBe("203.0.113.7");
});

test("with too few entries or an invalid IP address, the address and protocol of the direct connection are used", async () => {
  const direct = ["10.0.0.1", "http://api.test/a"] as [string, string];
  const proto = { "x-forwarded-proto": "https" };
  expect(await call(1, proto)).toEqual(direct);
  expect(await call(2, { ...proto, "x-forwarded-for": "203.0.113.7" })).toEqual(direct);
  const invalid = ["", "unknown", "_hidden", "256.1.1.1", "01.1.1.1", "1.2.3", "a::b::c", "::1]/x"];
  for (const value of [...invalid, "203.0.113.7,", "evil.test"]) {
    expect(await call(1, { ...proto, "x-forwarded-for": value })).toEqual(direct);
  }
});

test("replaces only the protocol", async () => {
  const urlOf = async (proto: string, url: string) => {
    const headers = {
      "x-forwarded-for": "203.0.113.7",
      "x-forwarded-proto": proto,
      "x-forwarded-host": "evil.test",
    };
    return (await call(1, headers, url))[1];
  };
  const path = "/%61/b%2Fc?next=http://x.test/";
  expect(await urlOf("https", `http://api.test${path}`)).toBe(`https://api.test${path}`);
  expect(await urlOf("https", "http://api.test:8080/a")).toBe("https://api.test:8080/a");
  expect(await urlOf("http", "https://api.test/a")).toBe("http://api.test/a");
  for (const proto of ["https, http", "HTTPS", "javascript", ""]) {
    expect(await urlOf(proto, "http://api.test/a")).toBe("http://api.test/a");
  }
});

test("the body and abort signal still work after the protocol is replaced", async () => {
  const headers = { "x-forwarded-for": "203.0.113.7", "x-forwarded-proto": "https" };
  const init = { method: "POST", body: "hello", headers };
  const response = await behindProxy(app, { hops: 1 }).fetch(
    new Request("http://api.test/a", init),
  );
  expect(await response.text()).toBe("hello");

  const client = new AbortController();
  let signal: AbortSignal | undefined;
  const inner = {
    fetch(request: Request) {
      signal = request.signal;
      return new Response();
    },
  };
  const request = new Request("http://api.test/a", { headers, signal: client.signal });
  await behindProxy(inner, { hops: 1 }).fetch(request);
  client.abort();
  expect(signal?.aborted).toBe(true);
});

test("with 0 hops, headers are ignored, and an invalid value throws at creation", async () => {
  expect(behindProxy(app, { hops: 0 })).toBe(app);
  for (const hops of [-1, 1.5, Number.NaN])
    expect(() => behindProxy(app, { hops })).toThrow("hops");
});

test("fetch ignores extra arguments from the runtime, and an app without serve still works", async () => {
  // Bun.serve and Workers pass a second argument, which must not be taken for the connection.
  const fetch = app.fetch as (request: Request, extra: unknown) => Promise<Response>;
  const response = await fetch(new Request("http://api.test/a"), { clientAddress: "6.6.6.6" });
  expect(await response.json()).toEqual([null, "http://api.test/a"]);

  const plain = { fetch: () => new Response("plain") };
  const request = new Request("http://api.test/a");
  expect(await (await serve(plain, request, noConnection)).text()).toBe("plain");
});
