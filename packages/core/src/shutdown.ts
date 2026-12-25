const signals = new WeakMap<Request, AbortSignal>();

/**
 * 給 adapter 使用。signal 在服務開始關閉時中止，不是切斷連線的時候。
 * 只用來結束 SSE 這類不會自己結束的回應，其他請求會繼續完成。
 */
export function setShutdownSignal(request: Request, signal: AbortSignal): void {
  signals.set(request, signal);
}

export function getShutdownSignal(request: Request): AbortSignal | undefined {
  return signals.get(request);
}

interface Connection {
  shutdown: AbortSignal;
  /** 中止這個請求的 c.signal。 */
  abort: (reason: unknown) => void;
}
const connections = new WeakMap<Request, Connection>();

/** createApp 記下 c.request 屬於哪一條連線。 */
export function setConnection(request: Request, connection: Connection): void {
  connections.set(request, connection);
}

/** 服務開始關閉時中止這個請求的 c.signal。回傳的函式取消登記。 */
export function abortOnShutdown(request: Request): () => void {
  const connection = connections.get(request);
  if (!connection) return () => {};
  const { shutdown, abort } = connection;
  const stop = () => abort(new Error("服務正在關閉"));
  if (shutdown.aborted) stop();
  else shutdown.addEventListener("abort", stop, { once: true });
  return () => shutdown.removeEventListener("abort", stop);
}
