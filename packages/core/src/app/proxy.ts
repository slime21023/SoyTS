import type { App } from "./connection.ts";
import { type Connection, noConnection, serve } from "./connection.ts";

export interface ProxyOptions {
  /**
   * How many of your own proxies a request passes through. With 0, forwarded headers are ignored.
   */
  hops: number;
}

/**
 * Some proxies add a port, such as `203.0.113.7:4711` or `[2001:db8::1]:4711`. Returns undefined if
 * it isn't an IP address.
 */
function parseAddress(entry: string): string | undefined {
  const v4 = /^(\d+\.\d+\.\d+\.\d+)(?::\d+)?$/.exec(entry)?.[1];
  if (v4 !== undefined) {
    // URL rewrites leading zeros and can't parse numbers above 255.
    const url = `http://${v4}`;
    return URL.canParse(url) && new URL(url).hostname === v4 ? v4 : undefined;
  }
  const v6 = /^\[([\da-f:.]+)\](?::\d+)?$/i.exec(entry)?.[1] ?? entry;
  return /^[\da-f:.]+$/i.test(v6) && URL.canParse(`http://[${v6}]`) ? v6 : undefined;
}

/**
 * Every proxy adds its client on the right, so count from there. Entries further left come from the
 * client and can't be trusted.
 */
function clientOf(request: Request, hops: number): string | undefined {
  const entries = request.headers.get("x-forwarded-for")?.split(",") ?? [];
  const entry = entries[entries.length - hops];
  return entry === undefined ? undefined : parseAddress(entry.trim());
}

// On Node.js, the signal of a garbage-collected Request never aborts, so this one has to live as
// long as the original.
const derived = new WeakMap<Request, Request>();

function withUrl(request: Request, url: string): Request {
  const init: RequestInit & { duplex?: "half" } = {
    method: request.method,
    headers: request.headers,
    signal: request.signal,
  };
  if (request.body !== null) {
    init.body = request.body;
    init.duplex = "half";
  }
  const result = new Request(url, init);
  derived.set(request, result);
  return result;
}

/**
 * Restores the client's address and protocol when the service runs behind your own proxies.
 * `c.clientAddress` comes from X-Forwarded-For, and the protocol of `request.url` from
 * X-Forwarded-Proto.
 *
 * Clients can fake these headers if they can reach the service without the proxies. If
 * X-Forwarded-For has too few entries or the entry isn't an IP address, the request didn't come
 * through all proxies, and both headers are ignored.
 */
export function behindProxy(app: App, { hops }: ProxyOptions): App {
  if (!Number.isInteger(hops) || hops < 0) {
    throw new RangeError(`hops must be an integer of 0 or more: ${hops}`);
  }
  if (hops === 0) return app;
  function forward(original: Request, connection: Connection) {
    const address = clientOf(original, hops);
    if (address === undefined) return serve(app, original, connection);
    const protocol = original.headers.get("x-forwarded-proto");
    // Replace only the protocol and leave the path as it is.
    const url =
      protocol === "https" || protocol === "http"
        ? original.url.replace(/^https?:/, `${protocol}:`)
        : original.url;
    const request = url === original.url ? original : withUrl(original, url);
    return serve(app, request, { ...connection, clientAddress: address });
  }
  return { fetch: (request) => forward(request, noConnection), serve: forward };
}
