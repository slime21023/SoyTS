import type { App } from "./app.ts";
import { type Lifecycle, startAll } from "./lifecycle.ts";
import type { Logger } from "./logger.ts";
import type { ServeOptions, Server } from "./server.ts";

export { type StartOptions, startAll } from "./lifecycle.ts";

export type Env = Readonly<Record<string, string | undefined>>;

/** 啟動一個服務需要的全部資料，是一般物件。 */
export interface Service {
  app: App;
  port: number;
  /** 監聽的位址。省略時接受所有介面的連線。 */
  hostname?: string | undefined;
  /** 依啟動順序排列，關閉時反向。HTTP 服務自動排在最後。 */
  parts?: readonly Lifecycle[];
  /** 啟動期限，預設 30 秒。 */
  startTimeoutMs?: number;
  /** 收到訊號後先繼續服務這麼久，預設 0。 */
  shutdownDelayMs?: number;
  /** 之後關閉元件的期限，預設 8 秒。 */
  shutdownTimeoutMs?: number;
}

/** 讀設定、建立元件、組裝 app。只建立物件，連線放在元件的 start。 */
export type DefineService = (context: { env: Env; logger: Logger }) => Service | Promise<Service>;

export interface RunOptions {
  logger?: Logger;
}

/** 運行時要提供的能力，由 adapter 實作。測試可以換成假物件。 */
export interface Host {
  readonly env: Env;
  createServer(app: App, options: ServeOptions): Server;
  /** 每次收到關閉訊號都呼叫 listener。 */
  onSignal(listener: () => void): void;
  exit(code: number): void;
}

/** 啟動服務，收到訊號後平順關閉。adapter 用它做出 run。 */
export async function runOn(
  host: Host,
  define: DefineService,
  { logger = console }: RunOptions = {},
): Promise<void> {
  let stopping = false;
  let serving = false;
  let service: Service | undefined;
  // startAll 之前還沒有元件要關閉。
  let stop = async (_signal: AbortSignal): Promise<void> => {};

  async function shutdown(): Promise<void> {
    const { shutdownDelayMs = 0, shutdownTimeoutMs = 8_000 } = service ?? {};
    // 還沒開始服務就沒有流量要等。
    if (serving && shutdownDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, shutdownDelayMs));
    }
    await within(shutdownTimeoutMs, "關閉逾時", stop);
  }

  host.onSignal(() => {
    if (stopping) return host.exit(1);
    stopping = true;
    shutdown().then(
      () => host.exit(0),
      (error) => {
        logger.error("關閉失敗", { error });
        host.exit(1);
      },
    );
  });

  try {
    const defined = await define({ env: host.env, logger });
    if (stopping) return;
    service = defined;
    const { app, port, hostname, parts = [], startTimeoutMs = 30_000 } = defined;
    const server = host.createServer(app, {
      port,
      logger,
      ...(hostname === undefined ? {} : { hostname }),
    });
    await within(startTimeoutMs, "啟動逾時", (signal) =>
      startAll([...parts, server], signal, {
        onShutdown: (given) => {
          stop = given;
        },
      }),
    );
    serving = true;
    logger.info("服務已啟動", { url: server.url.href });
  } catch (error) {
    // 收到訊號而中止的啟動，由 shutdown 決定結束代碼。
    if (stopping) {
      logger.warn("啟動沒有完成", { error });
      return;
    }
    logger.error("啟動失敗", { error });
    host.exit(1);
  }
}

/** 不用 AbortSignal.timeout：它的計時器不會讓 Node.js 程序存活。 */
async function within<T>(
  ms: number,
  reason: string,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(new Error(reason)), ms);
  try {
    return await work(deadline.signal);
  } finally {
    clearTimeout(timer);
  }
}
