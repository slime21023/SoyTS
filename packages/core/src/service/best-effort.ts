import type { Logger } from "../logger.ts";
import type { Lifecycle } from "./lifecycle.ts";

/**
 * Wraps a part so that a failed or slow stop logs a warning instead of failing the shutdown. Use it
 * for parts that aren't essential, such as sending telemetry. It waits 3 seconds by default.
 */
export function bestEffortStop(
  part: Lifecycle,
  { name, logger, timeoutMs = 3_000 }: { name: string; logger: Logger; timeoutMs?: number },
): Lifecycle {
  return {
    start: async (signal) => part.start?.(signal),
    async stop(signal) {
      const own = new AbortController();
      const limit = AbortSignal.any([signal, own.signal]);
      const timer = setTimeout(() => own.abort(new Error("Shutdown timed out")), timeoutMs);
      const aborted = new Promise<never>((_, reject) => {
        if (limit.aborted) reject(limit.reason);
        else limit.addEventListener("abort", () => reject(limit.reason), { once: true });
      });
      // If stop() throws synchronously, the race never starts, and nothing would catch a later
      // abort.
      aborted.catch(() => {});
      try {
        await Promise.race([part.stop?.(limit), aborted]);
      } catch (error) {
        logger.warn("A part didn't stop cleanly", { part: name, error });
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
