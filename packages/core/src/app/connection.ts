import type { Upgrade } from "../responses/socket.ts";

/** app 對外的進入點，只使用 Web 標準的 Request 與 Response。 */
export interface App {
  fetch(request: Request): Response | Promise<Response>;
  /**
   * adapter 改呼叫這個，才有用戶端位址、關閉通知和 WebSocket。省略時 adapter 呼叫 fetch。
   * 自己包裝 createApp 的結果時，兩個都要轉交。
   */
  serve?(request: Request, connection: Connection): Response | Promise<Response>;
}

/** adapter 提供的連線資料。每一項都要寫出來，做不到的寫 undefined。 */
export interface Connection {
  /** 直接連線的位址。不讀 X-Forwarded-For，那由 behindProxy 處理。 */
  readonly clientAddress: string | undefined;
  /**
   * 服務開始關閉時中止，不是切斷連線的時候。
   * 只用來結束 SSE 和 WebSocket 這類不會自己結束的連線，其他請求會繼續完成。
   */
  readonly shutdown: AbortSignal | undefined;
  /** 把請求升級成 WebSocket。只有帶 `Upgrade: websocket` 的請求需要。 */
  readonly upgrade: Upgrade | undefined;
}

/** 直接呼叫 `app.fetch` 時沒有連線資料。 */
export const noConnection: Connection = {
  clientAddress: undefined,
  shutdown: undefined,
  upgrade: undefined,
};

/** 把請求和連線資料交給 app。app 可能不是 createApp 建立的，只有 fetch。 */
export function serve(
  app: App,
  request: Request,
  connection: Connection,
): Response | Promise<Response> {
  return app.serve ? app.serve(request, connection) : app.fetch(request);
}

/** 雙協定監聽時，IPv4 會寫成 ::ffff:127.0.0.1。 */
export function plainAddress(address: string | undefined): string | undefined {
  return address?.replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, "");
}
