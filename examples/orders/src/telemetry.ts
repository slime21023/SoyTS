import { metrics, propagation, trace } from "@opentelemetry/api";
import { W3CTraceContextPropagator } from "@opentelemetry/core";
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-http";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { MeterProvider, PeriodicExportingMetricReader } from "@opentelemetry/sdk-metrics";
import { BatchSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace";
import type { Lifecycle, Logger } from "@soyts/core";

// 收集器連不上時只等這麼久，不用完整個關閉期限。
const flushTimeoutMs = 3_000;

/** 把 trace 和指標送到 OTLP 收集器。放在 startAll 的第一個，關閉時才會最後送完。 */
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
  return {
    async start() {
      trace.setGlobalTracerProvider(tracers);
      metrics.setGlobalMeterProvider(meters);
      propagation.setGlobalPropagator(new W3CTraceContextPropagator());
    },
    async stop() {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("送出逾時")), flushTimeoutMs);
      });
      try {
        await Promise.race([Promise.all([tracers.shutdown(), meters.shutdown()]), timeout]);
      } catch (error) {
        // 監控資料送不出去，不算服務關閉失敗。
        logger.warn("trace 或指標沒有送完", { error });
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
