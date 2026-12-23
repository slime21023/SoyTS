/** 各 adapter 啟動 app 之後回傳的控制介面。 */
export interface Server {
  readonly url: URL;
  /** 停止接收新連線，等進行中的請求完成。signal 中止時強制中斷剩下的連線。 */
  stop(signal?: AbortSignal): Promise<void>;
}

export interface ServeOptions {
  /** 0 代表由系統挑選可用的 port。 */
  port: number;
}
