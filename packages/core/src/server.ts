import type { Lifecycle } from "./lifecycle.ts";
import type { Logger } from "./logger.ts";

/** 各 adapter 建立的 HTTP 服務。可以和其他元件一起放進 startAll。 */
export interface Server extends Lifecycle {
  /** 啟動後才能讀取。 */
  readonly url: URL;
  start(signal?: AbortSignal): Promise<void>;
  /** 停止接收新連線，等進行中的請求完成。signal 中止時強制中斷剩下的連線。 */
  stop(signal?: AbortSignal): Promise<void>;
}

export interface ServeOptions {
  /** 0 代表由系統挑選可用的 port。 */
  port: number;
  /** 監聽的位址。省略時接受所有介面的連線。 */
  hostname?: string;
  /** app 之外的錯誤寫到這裡，預設是 console。 */
  logger?: Logger;
}
