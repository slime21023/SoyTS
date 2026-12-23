/** app 對外的進入點，只使用 Web 標準的 Request 與 Response。 */
export interface App {
  fetch(request: Request): Response | Promise<Response>;
}

/** 各 adapter 啟動 app 之後回傳的控制介面。 */
export interface Server {
  readonly url: URL;
  /** 停止接收新連線，等進行中的請求完成。 */
  stop(): Promise<void>;
}

export interface ServeOptions {
  /** 0 代表由系統挑選可用的 port。 */
  port: number;
}
