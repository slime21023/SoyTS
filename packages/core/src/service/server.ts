import type { Logger } from "../logger.ts";
import type { Lifecycle } from "./lifecycle.ts";

/** 各 adapter 建立的 HTTP 服務。run 會把它排在其他元件之後啟動。 */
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

// 主機名稱或 [IPv6]，可以帶 port。其他字元可能改變組出來的網址路徑。
const validHost = /^(\[[0-9a-fA-F:.]+\]|[\w.-]+)(:\d{1,5})?$/;

export const isValidHost = (host: string): boolean => validHost.test(host);

/** Request 不接受這些方法，adapter 要自己回 501。 */
export const unsupportedMethods: ReadonlySet<string> = new Set(["CONNECT", "TRACE", "TRACK"]);

/** 監聽所有介面時，回報可以直接連線的 localhost。 */
export function serverUrl(hostname: string | undefined, port: number): URL {
  const all = hostname === undefined || hostname === "0.0.0.0" || hostname === "::";
  const host = all ? "localhost" : hostname.includes(":") ? `[${hostname}]` : hostname;
  return new URL(`http://${host}:${port}/`);
}
