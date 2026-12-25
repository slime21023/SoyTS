# Log and trace requests

Every response has an `X-Request-ID` header. Add steps to `group("/", …)` to log requests and record traces and metrics:

```ts
// app.ts
import { createApp, type Logger, requestLog, routes } from "@soyts/core";
import { telemetry } from "@soyts/otel";

const { get, group } = routes();

export const createMyApp = (logger: Logger) =>
  createApp(
    [
      group("/", [telemetry(), requestLog({ logger })], [
        get("/health").handle(() => new Response("ok")),
      ]),
    ],
    { logger },
  );
```

## Log requests

`requestLog()` writes one entry per request with the method, path, route, status, duration, client address, and request ID. It leaves out the query string, headers, and body, because they can contain secrets.

- The default logger is `console`. Pass `createJsonLogger()` to write one JSON object per line.
- If the client disconnects and the request fails because of it, the status is logged as 499.
- The duration ends when the response is ready. It doesn't include streaming.

## Follow a request

Use `c.requestId` in your own log entries. The framework doesn't pass it around for you, so hand it to the functions that need it.

If a request already has a valid `X-Request-ID`, that value is used. The client can choose it, so use it for finding log entries and never for trust.

## Record traces and metrics

`@soyts/otel` uses the OpenTelemetry API. Your app decides what to sample and where to send it by registering an SDK. Without one, nothing is recorded.

| Step | Span | Metric (in seconds) |
| --- | --- | --- |
| `telemetry()` | `GET /orders/:id` | `http.server.request.duration` |
| `observed(job)` | `job <name>` | `soyts.job.duration` |

Put `telemetry()` first in the group so that it measures the other steps. Only [`cors`](cors.md) goes before it. Wrap jobs one by one: `jobs: [observed(cleanup)]`.

- Names and attributes follow the OpenTelemetry conventions for HTTP.
- Later steps can add attributes to `c.span`.
- The span attribute `soyts.request_id` matches `requestId` in the log. The log doesn't contain the trace ID.
- Only a 5xx marks a span as failed. If the client disconnects, `error.type` is `client_disconnected`.
- Requests that the adapter rejects before they reach your app aren't recorded.

## Export the data

[telemetry.ts in the orders example](https://github.com/slime21023/SoyTS/blob/master/examples/orders/src/telemetry.ts) sends traces and metrics to an OTLP collector. It's the first part of the service, so it stops last and can send what the others produced. `bestEffortStop` limits how long shutdown waits for it.

- To connect spans from a database client automatically, register an `AsyncLocalStorageContextManager` in your app.
- To continue traces from other services, register a `W3CTraceContextPropagator`.

> [!WARNING]
> With the propagator, clients choose the trace ID. By default, the SDK also follows the caller's sampling decision, so a client can force its requests to be recorded or hide them. Take this into account for public services.
