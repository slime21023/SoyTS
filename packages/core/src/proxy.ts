import type { App } from "./app.ts";
import { setClientAddress } from "./client-address.ts";
import { getShutdownSignal, setShutdownSignal } from "./shutdown.ts";
import { getUpgrade, setUpgrade } from "./socket.ts";

export interface ProxyOptions {
  /** 請求會經過幾層自己的代理。0 代表沒有代理，不採用任何轉送的 header。 */
  hops: number;
}

/** 有些代理會附上 port，例如 `203.0.113.7:4711` 或 `[2001:db8::1]:4711`。不是 IP 時回傳 undefined。 */
function parseAddress(entry: string): string | undefined {
  const v4 = /^(\d+\.\d+\.\d+\.\d+)(?::\d+)?$/.exec(entry)?.[1];
  if (v4 !== undefined) {
    // URL 會改寫開頭的 0，超過 255 時無法解析。
    const url = `http://${v4}`;
    return URL.canParse(url) && new URL(url).hostname === v4 ? v4 : undefined;
  }
  const v6 = /^\[([\da-f:.]+)\](?::\d+)?$/i.exec(entry)?.[1] ?? entry;
  return /^[\da-f:.]+$/i.test(v6) && URL.canParse(`http://[${v6}]`) ? v6 : undefined;
}

/** 每層代理把連線來源加在右邊，所以從右邊數。更左邊的由用戶端提供，不可信任。 */
function clientOf(request: Request, hops: number): string | undefined {
  const entries = request.headers.get("x-forwarded-for")?.split(",") ?? [];
  const entry = entries[entries.length - hops];
  return entry === undefined ? undefined : parseAddress(entry.trim());
}

// 在 Node 上，Request 被回收後 signal 就不會再中止，所以要和原本的請求活得一樣久。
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
  const shutdown = getShutdownSignal(request);
  if (shutdown) setShutdownSignal(result, shutdown);
  const upgrade = getUpgrade(request);
  if (upgrade) setUpgrade(result, upgrade);
  return result;
}

/**
 * 服務放在自己的代理後面時，還原用戶端的位址和協定：
 * `c.clientAddress` 取自 X-Forwarded-For，`request.url` 的協定取自 X-Forwarded-Proto。
 *
 * 外部不能繞過代理直接連線，否則這些 header 可以偽造。
 * X-Forwarded-For 的項目不足或不是 IP 時，代表請求沒有照預期經過代理，兩個 header 都不採用。
 */
export function behindProxy(app: App, { hops }: ProxyOptions): App {
  if (!Number.isInteger(hops) || hops < 0) {
    throw new RangeError(`hops 要是 0 以上的整數：${hops}`);
  }
  if (hops === 0) return app;
  return {
    fetch(original) {
      const address = clientOf(original, hops);
      if (address === undefined) return app.fetch(original);
      const protocol = original.headers.get("x-forwarded-proto");
      // 只換協定，路徑維持原樣。
      const url =
        protocol === "https" || protocol === "http"
          ? original.url.replace(/^https?:/, `${protocol}:`)
          : original.url;
      const request = url === original.url ? original : withUrl(original, url);
      setClientAddress(request, address);
      return app.fetch(request);
    },
  };
}
