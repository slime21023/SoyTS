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

// Methods known to the OpenTelemetry conventions for HTTP. Others become _OTHER, so that clients
// can't create any number of metrics.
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

// The boundaries that the conventions recommend, in seconds. The SDK's defaults are meant for
// milliseconds.
const boundaries = [0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.25, 0.5, 0.75, 1, 2.5, 5, 7.5, 10];

const headerGetter = {
  get: (headers: Headers, key: string) => headers.get(key) ?? undefined,
  keys: (headers: Headers) => [...headers.keys()],
};

/**
 * Whether the client disconnected before the time limit. A timeout has an HttpError as its reason.
 */
const clientGone = (signal: AbortSignal) => signal.aborted && !(signal.reason instanceof HttpError);

/**
 * Records a span and `http.server.request.duration` for each request. Put it first in `group("/",
 * …)`, with only `cors` before it.
 *
 * Names and attributes follow the OpenTelemetry conventions for HTTP. Later steps can use the span
 * as `c.span`.
 *
 * It leaves out the query string, headers, and body. The duration ends when the response is ready
 * and doesn't include streaming. If a request fails because the client disconnected, it has no
 * status, and `error.type` is `client_disconnected`.
 */
export function telemetry(): Wrap<Base, { span: Span }> {
  // Created on the first request, because the global MeterProvider might be registered after this
  // step. A histogram created before that would record nothing.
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
        // Without a registered context manager, with() only calls the function.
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
