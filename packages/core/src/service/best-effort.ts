import type { Logger } from "../logger.ts";
import type { Lifecycle } from "./lifecycle.ts";

/** 關閉失敗或太久時只記警告，不算服務關閉失敗。用在送出監控資料這類元件。 */
export function bestEffortStop(
  part: Lifecycle,
  { name, logger, timeoutMs = 3_000 }: { name: string; logger: Logger; timeoutMs?: number },
): Lifecycle {
  return {
    start: async (signal) => part.start?.(signal),
    async stop(signal) {
      const own = new AbortController();
      const limit = AbortSignal.any([signal, own.signal]);
      const timer = setTimeout(() => own.abort(new Error("關閉逾時")), timeoutMs);
      const aborted = new Promise<never>((_, reject) => {
        if (limit.aborted) reject(limit.reason);
        else limit.addEventListener("abort", () => reject(limit.reason), { once: true });
      });
      // stop 同步丟出錯誤時不會走到 race，之後的中止就沒有人接住。
      aborted.catch(() => {});
      try {
        await Promise.race([part.stop?.(limit), aborted]);
      } catch (error) {
        logger.warn("元件沒有正常關閉", { part: name, error });
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
