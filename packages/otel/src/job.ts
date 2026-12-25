import {
  type Attributes,
  context,
  type Histogram,
  metrics,
  ROOT_CONTEXT,
  SpanStatusCode,
  trace,
} from "@opentelemetry/api";
import type { Job } from "@soyts/core";
import { scope } from "./scope.ts";

// In seconds. Jobs take much longer than requests.
const boundaries = [0.1, 0.5, 1, 5, 10, 30, 60, 300, 900, 1800, 3600];

/**
 * Returns a job that behaves the same and also records a span and `soyts.job.duration` for each
 * run. Errors pass through, and the scheduler logs them.
 */
export function observed(job: Job): Job {
  let duration: Histogram | undefined;
  return {
    name: job.name,
    cron: job.cron,
    ...(job.timezone === undefined ? {} : { timezone: job.timezone }),
    async run(signal) {
      duration ??= metrics.getMeter(scope).createHistogram("soyts.job.duration", {
        description: "Duration of scheduled job runs.",
        unit: "s",
        advice: { explicitBucketBoundaries: boundaries },
      });
      const attributes: Attributes = { "soyts.job.name": job.name };
      const span = trace
        .getTracer(scope)
        .startSpan(`job ${job.name}`, { root: true, attributes: { ...attributes } });
      const start = performance.now();
      try {
        await context.with(trace.setSpan(ROOT_CONTEXT, span), () => job.run(signal));
      } catch (error) {
        attributes["error.type"] = error instanceof Error ? error.name : "_OTHER";
        span.setAttributes(attributes);
        span.recordException(error instanceof Error ? error : String(error));
        span.setStatus({ code: SpanStatusCode.ERROR });
        throw error;
      } finally {
        duration.record((performance.now() - start) / 1000, attributes);
        span.end();
      }
    },
  };
}
