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

/**
 * Reads the configuration, creates the parts, and assembles the app. Only create objects here, and
 * open connections in the `start` of a part.
 */
export type DefineService = (context: { env: Env; logger: Logger }) => Service | Promise<Service>;

export interface RunOptions {
  logger?: Logger;
}

/** What a runtime has to provide, implemented by an adapter. Tests can use a fake. */
export interface Host {
  readonly env: Env;
  createServer(app: App, options: ServeOptions): Server;
  /** Calls `listener` for every shutdown signal. */
  onSignal(listener: () => void): void;
  exit(code: number): void;
}

/** Starts a service and shuts it down cleanly after a signal. Adapters use it to provide `run`. */
export async function runOn(
  host: Host,
  define: DefineService,
  { logger = console }: RunOptions = {},
): Promise<void> {
  let stopping = false;
  let serving = false;
  let service: Service | undefined;
  // Until startAll runs, there's nothing to stop.
  let stop = async (_signal: AbortSignal): Promise<void> => {};
  let scheduler: Lifecycle | undefined;
  const interrupt = new AbortController();
  let jobsDone: Promise<void> | undefined;

  /** Triggers no new jobs and waits for the running ones. startAll controls the time limit. */
  function drainJobs(): Promise<void> | undefined {
    jobsDone ??= scheduler?.stop?.(new AbortController().signal);
    return jobsDone;
  }

  async function shutdown(): Promise<void> {
    const { shutdownDelayMs = 0, shutdownTimeoutMs = 8_000 } = service ?? {};
    void drainJobs();
    // Before the service is up, there's no traffic to wait for.
    if (serving && shutdownDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, shutdownDelayMs));
    }
    // Abort jobs and the remaining connections before the deadline. The last quarter is for
    // cleaning up and stopping the parts.
    const early = setTimeout(
      () => interrupt.abort(new Error("Shutdown timed out")),
      shutdownTimeoutMs * 0.75,
    );
    await within(shutdownTimeoutMs, "Shutdown timed out", stop).finally(() => clearTimeout(early));
  }

  host.onSignal(() => {
    if (stopping) return host.exit(1);
    stopping = true;
    shutdown().then(
      () => host.exit(0),
      (error) => {
        logger.error("Shutdown failed", { error });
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
    /**
     * A stream that never ends must not use up the time, so it's interrupted together with the
     * jobs.
     */
    const stopServer = async (signal: AbortSignal) => {
      await server.stop(AbortSignal.any([signal, interrupt.signal]));
      if (interrupt.signal.aborted) logger.warn("Shutdown cut connections that hadn't finished");
    };
    // Requests and jobs both use the parts, so they start last and stop first, at the same time.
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
    await within(startTimeoutMs, "Startup timed out", (signal) =>
      startAll([...parts, entry], signal, {
        onShutdown: (given) => {
          stop = given;
        },
      }),
    );
    serving = true;
    logger.info("Service started", { url: server.url.href });
  } catch (error) {
    // If a signal interrupted startup, shutdown decides the exit code.
    if (stopping) {
      logger.warn("Startup was interrupted", { error });
      return;
    }
    logger.error("Startup failed", { error });
    host.exit(1);
  }
}

/** Not AbortSignal.timeout, because its timer doesn't keep a Node.js process alive. */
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
