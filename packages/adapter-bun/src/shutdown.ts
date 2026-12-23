import type { Logger } from "@soyts/core";

export interface ShutdownOptions {
  /**
   * 收到訊號後先等這麼久才呼叫 stop，期間照常服務。預設 0。
   * 用在流量移除是非同步的環境，例如 Kubernetes。
   */
  delayMs?: number;
  /**
   * stop 開始後超過這個時間就中止傳給它的 signal，預設 8 秒。
   * delayMs 加上 timeoutMs 要比平台強制終止的期限短（docker stop 是 10 秒）。
   */
  timeoutMs?: number;
  logger?: Logger;
}

/**
 * 收到 SIGINT 或 SIGTERM 時呼叫 stop，完成後結束程序。
 * 關閉失敗時結束代碼是 1。關閉期間再收到訊號就立刻結束。
 */
export function onShutdownSignal(
  stop: (signal: AbortSignal) => Promise<void>,
  { delayMs = 0, timeoutMs = 8_000, logger = console }: ShutdownOptions = {},
): void {
  let stopping = false;

  async function shutdown(): Promise<void> {
    if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));

    // 不用 AbortSignal.timeout：它的計時器不會讓程序存活，
    // stop 卡住時程序可能直接以代碼 0 結束。
    const deadline = new AbortController();
    setTimeout(() => deadline.abort(new Error("關閉逾時")), timeoutMs);
    await stop(deadline.signal);
  }

  const handle = () => {
    if (stopping) process.exit(1);
    stopping = true;
    shutdown().then(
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
