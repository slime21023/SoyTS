/** 一個正在處理的請求。回應開始之後，串流仍要用到它。 */
interface Exchange {
  /** adapter 沒有提供關閉通知時是 undefined。 */
  shutdown: AbortSignal | undefined;
  /** 中止這個請求的 c.signal。 */
  abort: (reason: unknown) => void;
  /** 把開始回應之後才發生的錯誤寫進 app 的 logger。 */
  logError: (error: unknown) => void;
}
const exchanges = new WeakMap<Request, Exchange>();

/** createApp 記下 c.request 的資料。 */
export function setExchange(request: Request, exchange: Exchange): void {
  exchanges.set(request, exchange);
}

/** 服務開始關閉時中止這個請求的 c.signal。回傳的函式取消登記。 */
export function abortOnShutdown(request: Request): () => void {
  const { shutdown, abort } = exchanges.get(request) ?? {};
  if (!shutdown || !abort) return () => {};
  const stop = () => abort(new Error("服務正在關閉"));
  if (shutdown.aborted) stop();
  else shutdown.addEventListener("abort", stop, { once: true });
  return () => shutdown.removeEventListener("abort", stop);
}

const logged = new WeakSet<object>();

/** 由 core 記錄串流中途的錯誤，因為 Bun 只印到 stderr，Workers 只交給平台。 */
export function logStreamError(request: Request, error: unknown): void {
  const exchange = exchanges.get(request);
  if (!exchange) return;
  exchange.logError(error);
  if (typeof error === "object" && error !== null) logged.add(error);
}

/** 給 adapter 使用。送出回應時遇到的錯誤是否已經寫進 app 的 logger，避免重複記錄。 */
export function isLogged(error: unknown): boolean {
  return typeof error === "object" && error !== null && logged.has(error);
}
