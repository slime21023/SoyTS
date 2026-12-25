import type { App } from "../app/connection.ts";
import type { Logger } from "../logger.ts";
import { type Lifecycle, startAll } from "./lifecycle.ts";
import { createScheduler, type Job } from "./scheduler.ts";
import type { ServeOptions, Server } from "./server.ts";

export type Env = Readonly<Record<string, string | undefined>>;

/** Everything `run` needs to start a service. */
export interface Service {
  app: App;
  port: number;
  /** Address to listen on. Defaults to all interfaces. */
  hostname?: string | undefined;
  /**
   * Started in order and stopped in reverse. The HTTP server and the jobs start after all parts
   * and stop before them.
   */
  parts?: readonly Lifecycle[];
  /** Scheduled once the server is up. No new runs start after a shutdown signal. */
  jobs?: readonly Job[];
  /** Time allowed for startup. Defaults to 30 seconds. */
  startTimeoutMs?: number;
  /** How long to keep serving after a shutdown signal. Defaults to 0. */
  shutdownDelayMs?: number;
  /**
   * Time allowed for stopping after `shutdownDelayMs`. Defaults to 8 seconds. When three quarters
   * of it has passed, running jobs are aborted and open connections are cut.
   */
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
  let scheduler: Lifecycle | undefined;
  const interrupt = new AbortController();
  let jobsDone: Promise<void> | undefined;

  /** 不再觸發新的 job，等執行中的結束。期限由 startAll 控制。 */
  function drainJobs(): Promise<void> | undefined {
    jobsDone ??= scheduler?.stop?.(new AbortController().signal);
    return jobsDone;
  }

  async function shutdown(): Promise<void> {
    const { shutdownDelayMs = 0, shutdownTimeoutMs = 8_000 } = service ?? {};
    void drainJobs();
    // 還沒開始服務就沒有流量要等。
    if (serving && shutdownDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, shutdownDelayMs));
    }
    // 期限前就中止 job 和剩下的連線，留四分之一的時間收尾，元件也才來得及關閉。
    const early = setTimeout(
      () => interrupt.abort(new Error("關閉逾時")),
      shutdownTimeoutMs * 0.75,
    );
    await within(shutdownTimeoutMs, "關閉逾時", stop).finally(() => clearTimeout(early));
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
    const { app, port, hostname, parts = [], jobs = [], startTimeoutMs = 30_000 } = defined;
    const timer = createScheduler(jobs, { logger, interrupt: interrupt.signal });
    scheduler = timer;
    const server = host.createServer(app, {
      port,
      logger,
      ...(hostname === undefined ? {} : { hostname }),
    });
    /** 不會自己結束的串流不能用完期限，所以和 job 同時中斷。 */
    const stopServer = async (signal: AbortSignal) => {
      await server.stop(AbortSignal.any([signal, interrupt.signal]));
      if (interrupt.signal.aborted) logger.warn("關閉時切斷了還沒結束的連線");
    };
    // 請求和 job 都用到 parts，所以一起最後啟動、同時最先關閉。
    const entry: Lifecycle = {
      async start(signal) {
        await server.start(signal);
        if (!stopping) await timer.start?.(signal);
      },
      async stop(signal) {
        const results = await Promise.allSettled([stopServer(signal), drainJobs()]);
        for (const result of results) if (result.status === "rejected") throw result.reason;
      },
    };
    await within(startTimeoutMs, "啟動逾時", (signal) =>
      startAll([...parts, entry], signal, {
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
