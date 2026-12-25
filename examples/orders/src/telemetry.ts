import { metrics, propagation, trace } from "@opentelemetry/api";
import { W3CTraceContextPropagator } from "@opentelemetry/core";
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-http";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { MeterProvider, PeriodicExportingMetricReader } from "@opentelemetry/sdk-metrics";
import { BatchSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace";
import { bestEffortStop, type Lifecycle, type Logger } from "@soyts/core";

/**
 * Sends traces and metrics to an OTLP collector. Put it first in `parts`, so that it stops last and
 * sends everything.
 */
export function exportTelemetry(endpoint: string, logger: Logger): Lifecycle {
  const base = endpoint.replace(/\/+$/, "");
  const resource = resourceFromAttributes({ "service.name": "orders" });
  const traceExporter = new OTLPTraceExporter({ url: `${base}/v1/traces` });
  const metricExporter = new OTLPMetricExporter({ url: `${base}/v1/metrics` });
  const tracers = new TracerProvider({
    resource,
    spanProcessors: [new BatchSpanProcessor({ exporter: traceExporter })],
  });
  const meters = new MeterProvider({
    resource,
    readers: [new PeriodicExportingMetricReader({ exporter: metricExporter })],
  });
  const part: Lifecycle = {
    async start() {
      trace.setGlobalTracerProvider(tracers);
      metrics.setGlobalMeterProvider(meters);
      propagation.setGlobalPropagator(new W3CTraceContextPropagator());
    },
    stop: async () => void (await Promise.all([tracers.shutdown(), meters.shutdown()])),
  };
  return bestEffortStop(part, { name: "telemetry", logger });
}
