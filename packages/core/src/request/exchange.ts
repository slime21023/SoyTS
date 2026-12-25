/** A request in progress. A stream still needs it after the response has started. */
interface Exchange {
  /** Undefined if the adapter doesn't announce shutdown. */
  shutdown: AbortSignal | undefined;
  /** Aborts `c.signal` of this request. */
  abort: (reason: unknown) => void;
  /** Logs an error that happens after the response has started. */
  logError: (error: unknown) => void;
}
const exchanges = new WeakMap<Request, Exchange>();

/** Called by createApp for each `c.request`. */
export function setExchange(request: Request, exchange: Exchange): void {
  exchanges.set(request, exchange);
}

/**
 * Aborts `c.signal` of this request when the service starts to shut down. Returns a function that
 * undoes this.
 */
export function abortOnShutdown(request: Request): () => void {
  const { shutdown, abort } = exchanges.get(request) ?? {};
  if (!shutdown || !abort) return () => {};
  const stop = () => abort(new Error("The service is shutting down"));
  if (shutdown.aborted) stop();
  else shutdown.addEventListener("abort", stop, { once: true });
  return () => shutdown.removeEventListener("abort", stop);
}

const logged = new WeakSet<object>();

/**
 * core logs errors in the middle of a stream, because Bun only prints them to stderr and Workers
 * only passes them to the platform.
 */
export function logStreamError(request: Request, error: unknown): void {
  const exchange = exchanges.get(request);
  if (!exchange) return;
  exchange.logError(error);
  if (typeof error === "object" && error !== null) logged.add(error);
}

/**
 * For adapters. Tells whether an error during sending is already in the app's log, so that it isn't
 * logged twice.
 */
export function isLogged(error: unknown): boolean {
  return typeof error === "object" && error !== null && logged.has(error);
}
