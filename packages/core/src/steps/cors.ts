import type { Base } from "../request/context.ts";
import { toProblemResponse } from "../request/errors.ts";
import type { AnyStep, Wrap } from "../request/pipeline.ts";
import { requestIdHeader } from "../request/request-id.ts";
import { editHeaders } from "../request/response-headers.ts";

export interface CorsOptions {
  /** 允許的來源，例如 `["https://app.example.com"]`。`"*"` 代表任何網站都能讀取回應。 */
  origins: "*" | readonly string[];
  /** 允許瀏覽器帶 cookie。不可搭配 `"*"`。用 Authorization header 時不需要。 */
  credentials?: boolean;
  /** 允許的方法。省略時依預檢的要求回覆，不存在的方法之後會得到 405。 */
  methods?: readonly string[];
  /** 允許的請求 header。省略時依預檢的要求回覆。 */
  headers?: readonly string[];
  /** 前端的程式可以讀取的回應 header，預設是 `["x-request-id"]`。 */
  exposeHeaders?: readonly string[];
  /** 瀏覽器可以沿用預檢結果的秒數，預設 600。 */
  maxAgeSeconds?: number;
}

const corsSteps = new WeakSet<object>();

/** 瀏覽器送的 Origin 是「協定://主機[:port]」，逐字比對，寫法不同就永遠不會符合。 */
export function assertOrigin(origin: string, owner = "cors"): void {
  let valid = /^[a-z][a-z\d+.-]*:\/\/[^/?#@*\s]+$/.test(origin);
  // 其他協定（例如 App 內嵌網頁的 capacitor://）沒有標準寫法可以比對。
  if (valid && /^https?:/.test(origin)) {
    valid = URL.canParse(origin) && new URL(origin).origin === origin;
  }
  if (!valid) {
    throw new TypeError(
      `${owner} 的來源 "${origin}" 不合法，要寫成 "https://app.example.com"：小寫，沒有路徑、預設的 port 和萬用字元`,
    );
  }
}

/**
 * 讓其他網站的前端可以呼叫。放在 `group` 的第一個步驟，通常是 `group("/", …)`。
 *
 * 預檢由它直接回應，不經過後面的 guard，因為瀏覽器的預檢不帶憑證。
 * 真正的請求照常經過所有步驟，錯誤回應也會帶 CORS header。
 *
 * 它只決定前端能不能讀取回應，不會擋下請求，不能用來防止 CSRF。
 */
export function cors({
  origins,
  credentials = false,
  methods,
  headers: requestHeaders,
  exposeHeaders = [requestIdHeader],
  maxAgeSeconds = 600,
}: CorsOptions): Wrap<Base> {
  if (origins === "*") {
    if (credentials) throw new TypeError('cors 的 credentials 不可搭配 origins: "*"');
  } else {
    // 少了括號的字串會被拆成單一字元。
    if (!Array.isArray(origins)) throw new TypeError('cors 的 origins 要是陣列或 "*"');
    for (const origin of origins) assertOrigin(origin);
  }
  if (!Number.isInteger(maxAgeSeconds) || maxAgeSeconds < 0) {
    throw new RangeError(`cors 的 maxAgeSeconds 不能是 ${maxAgeSeconds}`);
  }
  const allowed = new Set(origins === "*" ? [] : origins);

  /** 加上允許的來源。不允許時回傳 false。 */
  function allow(headers: Headers, origin: string | null): boolean {
    if (origins === "*") {
      headers.set("access-control-allow-origin", "*");
      return true;
    }
    // 不論有沒有允許都要加，否則快取會把一個來源的回應給另一個來源。
    headers.append("vary", "Origin");
    if (origin === null || !allowed.has(origin)) return false;
    headers.set("access-control-allow-origin", origin);
    if (credentials) headers.set("access-control-allow-credentials", "true");
    return true;
  }

  function preflight(request: Request, method: string): Response {
    const headers = new Headers();
    if (allow(headers, request.headers.get("origin"))) {
      headers.set("access-control-allow-methods", methods?.join(", ") ?? method);
      const wanted =
        requestHeaders?.join(", ") ?? request.headers.get("access-control-request-headers");
      if (wanted) headers.set("access-control-allow-headers", wanted);
      headers.set("access-control-max-age", String(maxAgeSeconds));
    }
    return new Response(null, { status: 204, headers });
  }

  const step: Wrap<Base> = {
    async around({ request }, next) {
      const origin = request.headers.get("origin");
      const method = request.headers.get("access-control-request-method");
      if (request.method === "OPTIONS" && origin !== null && method !== null) {
        return preflight(request, method);
      }
      // createApp 仍會把 5xx 的原因寫進 log。
      const response = await next().catch(toProblemResponse);
      return editHeaders(response, (headers) => {
        // handler 自己決定了就保留，例如對所有網站公開的檔案。
        if (headers.has("access-control-allow-origin")) return;
        if (allow(headers, origin) && exposeHeaders.length > 0) {
          headers.set("access-control-expose-headers", exposeHeaders.join(", "));
        }
      });
    },
  };
  corsSteps.add(step);
  return step;
}

/** 路由沒有自己的 OPTIONS，寫在路由上的 cors 收不到預檢。 */
export function assertNoCors(label: string, steps: readonly AnyStep[]): void {
  if (steps.some((step) => corsSteps.has(step))) {
    throw new TypeError(`${label} 的 cors 收不到預檢請求，要放在 group 的步驟裡`);
  }
}

/** guard 先執行的話會拒絕預檢，因為預檢不帶憑證。steps 包含外層的步驟。 */
export function assertCorsFirst(label: string, steps: readonly AnyStep[]): void {
  const index = steps.findIndex((step) => corsSteps.has(step));
  if (index < 0) return;
  const guard = steps.slice(0, index).find((step) => typeof step === "function");
  if (guard) {
    const name = guard.name || "沒有名稱的 guard";
    throw new TypeError(`group "${label}" 的 cors 要放在 ${name} 前面，否則預檢請求會被拒絕`);
  }
  if (steps.slice(index + 1).some((step) => corsSteps.has(step))) {
    throw new TypeError(`group "${label}" 有兩個 cors，外層的會先回應預檢，只能留一個`);
  }
}
