import type { Logger } from "@soyts/core";

export interface ShutdownOptions {
  /** 超過這個時間就中止傳給 stop 的 signal，預設 10 秒。 */
  timeoutMs?: number;
  logger?: Logger;
}

/**
 * 收到 SIGINT 或 SIGTERM 時呼叫 stop，完成後結束程序。
 * 關閉失敗時結束代碼是 1。關閉期間再收到訊號就立刻結束。
 */
export function onShutdownSignal(
  stop: (signal: AbortSignal) => Promise<void>,
  { timeoutMs = 10_000, logger = console }: ShutdownOptions = {},
): void {
  let stopping = false;
  const handle = () => {
    if (stopping) process.exit(1);
    stopping = true;

    // 不用 AbortSignal.timeout：它的計時器不會讓程序存活，
    // stop 卡住時程序可能直接以代碼 0 結束。
    const deadline = new AbortController();
    setTimeout(() => deadline.abort(new Error("關閉逾時")), timeoutMs);
    stop(deadline.signal).then(
      () => process.exit(0),
      (error) => {
        logger.error("關閉失敗", { error });
        process.exit(1);
      },
    );
  };
  process.on("SIGINT", handle);
  process.on("SIGTERM", handle);
}
