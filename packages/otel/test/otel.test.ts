import { afterEach, beforeEach, expect, test } from "bun:test";
import { context, metrics, propagation, SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { W3CTraceContextPropagator } from "@opentelemetry/core";
import {
  AggregationTemporality,
  type HistogramMetricData,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
} from "@opentelemetry/sdk-metrics";
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from "@opentelemetry/sdk-trace";
import {
  type AppOptions,
  type Base,
  type Context,
  createApp,
  HttpError,
  type Items,
  routes,
  toProblemResponse,
  wrap,
} from "@soyts/core";
import { observed, telemetry } from "../src/index.ts";

const silent = { info() {}, warn() {}, error() {} };
type Traced = Context<Base, [ReturnType<typeof telemetry>]>;
const { get, on } = routes<Traced>();

let spans: InMemorySpanExporter;
let exported: InMemoryMetricExporter;
let meters: MeterProvider;

function register() {
  spans = new InMemorySpanExporter();
  exported = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
  meters = new MeterProvider({
    readers: [new PeriodicExportingMetricReader({ exporter: exported })],
  });
  trace.setGlobalTracerProvider(
    new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter: spans })] }),
  );
  metrics.setGlobalMeterProvider(meters);
  propagation.setGlobalPropagator(new W3CTraceContextPropagator());
}

function unregister() {
  trace.disable();
  metrics.disable();
  propagation.disable();
  context.disable();
}

beforeEach(register);
afterEach(async () => {
  unregister();
  await meters.shutdown();
});

async function histogram(name: string) {
  await meters.forceFlush();
  const all =
    exported
      .getMetrics()
      .at(-1)
      ?.scopeMetrics.flatMap((item) => item.metrics) ?? [];
  return all.find((item) => item.descriptor.name === name) as HistogramMetricData | undefined;
}

const durations = async () =>
  (await histogram("http.server.request.duration"))?.dataPoints.map((point) => point.attributes);

function setup(items: Items<Traced>, options: AppOptions = {}) {
  const app = createApp([routes().group("/", [telemetry()], items)], {
    logger: silent,
    ...options,
  });
  return (path: string, init?: RequestInit) =>
    app.fetch(new Request(`http://localhost${path}`, init));
}

const boom = () => {
  throw new Error("boom");
};

test("spans and metrics are named by the route pattern, without the query string", async () => {
  const call = setup([get("/orders/:id").handle(() => new Response("ok"))]);
  await call("/orders/1?token=secret", { headers: { "x-request-id": "req-1" } });
  await call("/orders/2");

  const [span] = spans.getFinishedSpans();
  expect(span?.name).toBe("GET /orders/:id");
  expect(span?.kind).toBe(SpanKind.SERVER);
  expect(span?.attributes).toEqual({
    "http.request.method": "GET",
    "url.scheme": "http",
    "url.path": "/orders/1",
    "http.route": "/orders/:id",
    "http.response.status_code": 200,
    "soyts.request_id": "req-1",
  });
  const metric = await histogram("http.server.request.duration");
  expect(metric?.descriptor.unit).toBe("s");
  expect(metric?.dataPoints).toHaveLength(1);
  expect(metric?.dataPoints[0]?.value.count).toBe(2);
  expect(metric?.dataPoints[0]?.value.buckets.boundaries[0]).toBe(0.005);
  expect(metric?.dataPoints[0]?.attributes).toEqual({
    "http.request.method": "GET",
    "url.scheme": "http",
    "http.route": "/orders/:id",
    "http.response.status_code": 200,
  });
});

test("continues an upstream traceparent, and starts a new trace if it's invalid", async () => {
  const call = setup([get("/").handle(() => new Response("ok"))]);
  const traceId = "0af7651916cd43dd8448eb211c80319c";
  await call("/", { headers: { traceparent: `00-${traceId}-b7ad6b7169203331-01` } });
  await call("/", { headers: { traceparent: "garbage" } });

  const [linked, fresh] = spans.getFinishedSpans();
  expect(linked?.spanContext().traceId).toBe(traceId);
  expect(linked?.parentSpanContext?.spanId).toBe("b7ad6b7169203331");
  expect(fresh?.spanContext().traceId).not.toBe(traceId);
  expect(fresh?.parentSpanContext).toBeUndefined();
});

test("only a 5xx is an error, including one that a wrap turned into a response", async () => {
  const convert = wrap(async (_c, next) => {
    try {
      return await next();
    } catch (error) {
      return toProblemResponse(error);
    }
  });
  const call = setup([
    get("/forbidden").handle(() => {
      throw new HttpError(403);
    }),
    get("/broken").handle(boom),
    get("/converted").wrap(convert).handle(boom),
  ]);
  for (const path of ["/forbidden", "/nothing", "/broken", "/converted"]) await call(path);

  const seen = spans.getFinishedSpans().map((span) => ({
    name: span.name,
    status: span.attributes["http.response.status_code"],
    type: span.attributes["error.type"],
    error: span.status.code === SpanStatusCode.ERROR,
    events: span.events.length,
  }));
  expect(seen).toEqual([
    { name: "GET /forbidden", status: 403, type: undefined, error: false, events: 0 },
    { name: "GET", status: 404, type: undefined, error: false, events: 0 },
    { name: "GET /broken", status: 500, type: "500", error: true, events: 1 },
    { name: "GET /converted", status: 500, type: "500", error: true, events: 0 },
  ]);
});

test("a disconnect isn't a server error, and a timeout is recorded as 503", async () => {
  const client = new AbortController();
  const wait = (before: () => void) =>
    get("/").handle(
      (c) =>
        new Promise((_, reject) => {
          c.signal.addEventListener("abort", () => reject(c.signal.reason));
          before();
        }),
    );
  await setup([wait(() => client.abort())])("/", { signal: client.signal });
  await setup([wait(() => {})], { timeoutMs: 20 })("/");

  const [gone, late] = spans.getFinishedSpans();
  expect(gone?.attributes["error.type"]).toBe("client_disconnected");
  expect(gone?.attributes).not.toHaveProperty("http.response.status_code");
  expect(gone?.status.code).toBe(SpanStatusCode.UNSET);
  expect(late?.attributes["http.response.status_code"]).toBe(503);
  expect(late?.status.code).toBe(SpanStatusCode.ERROR);
});

test("arbitrary HTTP methods don't add metrics", async () => {
  const call = setup([on("PURGE")("/").handle(() => new Response("ok"))]);
  await call("/", { method: "PURGE" });
  await call("/", { method: "XYZZY" });

  const [purge] = spans.getFinishedSpans();
  expect(purge?.name).toBe("HTTP /");
  expect(purge?.attributes["http.request.method_original"]).toBe("PURGE");
  expect((await durations())?.map((item) => item["http.request.method"])).toEqual([
    "_OTHER",
    "_OTHER",
  ]);
});

test("c.span is the current span, and with a context manager, child spans attach to it", async () => {
  const query = () => trace.getTracer("db").startSpan("query").end();
  const call = setup([
    get("/").handle(async (c) => {
      c.span.setAttribute("app.items", 3);
      await Bun.sleep(1);
      query();
      return new Response("ok");
    }),
  ]);
  await call("/");
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  await Promise.all([call("/"), call("/")]);

  const [orphan, first, ...rest] = spans.getFinishedSpans();
  expect(orphan?.parentSpanContext).toBeUndefined();
  expect(first?.attributes["app.items"]).toBe(3);
  const requests = rest.filter((span) => span.name === "GET /").map((s) => s.spanContext().spanId);
  const parents = rest
    .filter((span) => span.name === "query")
    .map((span) => span.parentSpanContext?.spanId as string);
  expect(parents.sort()).toEqual(requests.sort());
  expect(new Set(parents).size).toBe(2);
});

test("a provider registered after assembly still records, and responses work without one", async () => {
  unregister();
  const items = [get("/").handle(() => new Response("ok"))];
  const early = setup(items);
  expect((await setup(items)("/")).status).toBe(200);
  await meters.shutdown();
  register();
  await early("/");
  expect(spans.getFinishedSpans()).toHaveLength(1);
  expect(await durations()).toHaveLength(1);
});

test("observed records the duration and result of a job, and errors still pass through", async () => {
  const { signal } = new AbortController();
  let received: AbortSignal | undefined;
  const good = observed({
    name: "cleanup",
    cron: "@daily",
    timezone: "Asia/Taipei",
    run: async (given) => {
      received = given;
    },
  });
  const bad = observed({
    name: "report",
    cron: "@daily",
    run: () => Promise.reject(new TypeError()),
  });
  expect(good).toMatchObject({ name: "cleanup", cron: "@daily", timezone: "Asia/Taipei" });
  await good.run(signal);
  expect(received).toBe(signal);
  await expect(bad.run(signal)).rejects.toThrow(TypeError);

  expect(spans.getFinishedSpans().map((span) => [span.name, span.status.code])).toEqual([
    ["job cleanup", SpanStatusCode.UNSET],
    ["job report", SpanStatusCode.ERROR],
  ]);
  const metric = await histogram("soyts.job.duration");
  expect(metric?.dataPoints.map((point) => point.attributes)).toEqual([
    { "soyts.job.name": "cleanup" },
    { "soyts.job.name": "report", "error.type": "TypeError" },
  ]);
});
