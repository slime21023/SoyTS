import {
  type Attributes,
  context,
  type Histogram,
  metrics,
  propagation,
  ROOT_CONTEXT,
  type Span,
  SpanKind,
  SpanStatusCode,
  trace,
} from "@opentelemetry/api";
import { type Base, HttpError, toProblemResponse, type Wrap } from "@soyts/core";
import { scope } from "./scope.ts";

// OTel HTTP 規範認得的方法。其他的記成 _OTHER，用戶端才不能任意增加指標的數量。
const knownMethods = new Set([
  "CONNECT",
  "DELETE",
  "GET",
  "HEAD",
  "OPTIONS",
  "PATCH",
  "POST",
  "PUT",
  "QUERY",
  "TRACE",
]);

// 規範建議的分界，單位是秒。SDK 的預設值是給毫秒用的。
const boundaries = [0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.25, 0.5, 0.75, 1, 2.5, 5, 7.5, 10];

const headerGetter = {
  get: (headers: Headers, key: string) => headers.get(key) ?? undefined,
  keys: (headers: Headers) => [...headers.keys()],
};

/** 用戶端是否在時限之前就離線。逾時的理由是 HttpError。 */
const clientGone = (signal: AbortSignal) => signal.aborted && !(signal.reason instanceof HttpError);

/**
 * 每個請求產生一個 span 和一筆 `http.server.request.duration`，放在 group("/", …) 的第一個，只有 cors 在它前面。
 * 名稱與屬性依照 OpenTelemetry 的 HTTP 規範，後面的步驟用 c.span 取得 span。
 *
 * 不記 query string、header 和 body。耗時算到回應產生為止，不含串流傳送。
 * 用戶端先離線而失敗的請求沒有狀態碼，error.type 是 client_disconnected。
 */
export function telemetry(): Wrap<Base, { span: Span }> {
  // 第一個請求才建立：全域的 MeterProvider 可能比這個步驟晚註冊，太早拿到的不會記錄。
  let duration: Histogram | undefined;
  return {
    async around(c, next) {
      duration ??= metrics.getMeter(scope).createHistogram("http.server.request.duration", {
        description: "Duration of HTTP server requests.",
        unit: "s",
        advice: { explicitBucketBoundaries: boundaries },
      });
      const { method: original, url, headers } = c.request;
      const { protocol, pathname } = new URL(url);
      const method = knownMethods.has(original) ? original : "_OTHER";
      const attributes: Attributes = {
        "http.request.method": method,
        "url.scheme": protocol.slice(0, -1),
      };
      if (c.route !== undefined) attributes["http.route"] = c.route;

      const name = method === "_OTHER" ? "HTTP" : method;
      const parent = propagation.extract(ROOT_CONTEXT, headers, headerGetter);
      const span = trace.getTracer(scope).startSpan(
        c.route === undefined ? name : `${name} ${c.route}`,
        {
          kind: SpanKind.SERVER,
          attributes: {
            ...attributes,
            "url.path": pathname,
            "soyts.request_id": c.requestId,
            ...(method === "_OTHER" ? { "http.request.method_original": original } : {}),
          },
        },
        parent,
      );

      const start = performance.now();
      const finish = (status: number | undefined) => {
        const outcome: Attributes = {};
        if (status === undefined) outcome["error.type"] = "client_disconnected";
        else {
          outcome["http.response.status_code"] = status;
          if (status >= 500) {
            outcome["error.type"] = String(status);
            span.setStatus({ code: SpanStatusCode.ERROR });
          }
        }
        span.setAttributes(outcome);
        duration?.record((performance.now() - start) / 1000, { ...attributes, ...outcome });
        span.end();
      };

      try {
        // 沒有註冊 context manager 時，with 只是直接呼叫。
        const response = await context.with(trace.setSpan(parent, span), () => next({ span }));
        finish(response.status);
        return response;
      } catch (error) {
        const { status } = toProblemResponse(error);
        if (status >= 500 && clientGone(c.signal)) finish(undefined);
        else {
          if (status >= 500) span.recordException(error instanceof Error ? error : String(error));
          finish(status);
        }
        throw error;
      }
    },
  };
}
