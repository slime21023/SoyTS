import { HttpError, ValidationError } from "./errors.ts";
import type { Logger } from "./logger.ts";

/** 文字訊息是字串，二進位訊息是 Uint8Array。 */
export type SocketMessage = string | Uint8Array;

/** 一條 WebSocket 連線。`for await` 依序收訊息，連線結束時迴圈也結束。 */
export interface Socket extends AsyncIterable<SocketMessage> {
  /**
   * 送出一則訊息，緩衝區有空間時完成。等它完成再送下一則，才不會超過用戶端的速度。
   * 連線已經結束時不送，也不丟錯誤。
   */
  send(message: SocketMessage): Promise<void>;
  /** 關閉連線。code 是 1000 或 3000 到 4999。 */
  close(code?: number, reason?: string): void;
}

export interface SocketLimits {
  /**
   * 允許哪些網站的網頁連線，例如 `["https://app.example.com"]`。同一個主機一律允許。
   * 瀏覽器的 WebSocket 不受 CORS 限制，卻會帶 cookie，所以預設拒絕其他網站。
   */
  origins?: "*" | readonly string[];
  /** 單則訊息的位元組上限，預設 1 MiB，最多 16 MiB。 */
  maxMessageBytes?: number;
}

/** 所有 adapter 都要能接收這麼大的訊息，沒送出的資料超過它就切斷連線。 */
export const maxSocketBytes = 16 * 1024 * 1024;

/** adapter 提供的連線。 */
export interface Transport {
  /** 緩衝區滿時回傳 promise，有空間或連線結束時完成。 */
  send(message: SocketMessage): Promise<void> | undefined;
  close(code: number, reason: string): void;
  /** 暫停與繼續接收。平台做不到時省略，來不及處理的連線會被關閉。 */
  pause?(): void;
  resume?(): void;
}

/** 連線的事件，由 adapter 呼叫。 */
export interface Receiver {
  message(message: SocketMessage): void;
  /** 連線已經結束，不論原因。 */
  closed(): void;
  /** handler 結束時完成，不會失敗。平台在斷線後會停止程式時，用它等待收尾。 */
  readonly finished: Promise<void>;
}

/** 所有步驟都通過後，createApp 交給 adapter 的資料。 */
export interface Accept {
  /** 要加在 101 回應的 header。 */
  headers: Headers;
  /** 連線接好後呼叫一次。 */
  open(transport: Transport): Receiver;
}

/** 把請求升級成 WebSocket，回傳 app.fetch 的結果。做不到就丟出錯誤。 */
export type Upgrade = (accept: Accept) => Response;

const upgrades = new WeakMap<Request, Upgrade>();

/** 給 adapter 使用，只有帶 `Upgrade: websocket` 的請求需要。 */
export function setUpgrade(request: Request, upgrade: Upgrade): void {
  upgrades.set(request, upgrade);
}

export function getUpgrade(request: Request): Upgrade | undefined {
  return upgrades.get(request);
}

export function isWebSocketRequest(request: Request): boolean {
  return request.headers.get("upgrade")?.toLowerCase() === "websocket";
}

/** 確認是合法的握手，而且來自允許的網站。 */
export function checkHandshake(request: Request, origins: "*" | readonly string[]): void {
  const { headers, method, url } = request;
  if (method !== "GET" || !isWebSocketRequest(request)) {
    throw new HttpError(426, {
      detail: "這個路徑只接受 WebSocket",
      headers: { upgrade: "websocket", connection: "Upgrade" },
    });
  }
  if (headers.get("sec-websocket-version") !== "13") {
    throw new HttpError(426, {
      detail: "只支援 WebSocket 第 13 版",
      headers: { upgrade: "websocket", connection: "Upgrade", "sec-websocket-version": "13" },
    });
  }
  if (!/^[A-Za-z\d+/]{22}==$/.test(headers.get("sec-websocket-key") ?? "")) {
    throw new HttpError(400, { detail: "Sec-WebSocket-Key 不合法" });
  }
  const origin = headers.get("origin");
  // 沒有 Origin 的不是瀏覽器，身分由 guard 檢查。
  if (origin === null || origins === "*" || origins.includes(origin)) return;
  // 只比對主機：代理後面的服務看到的協定不一定正確。
  if (URL.canParse(origin) && new URL(origin).host === new URL(url).host) return;
  throw new HttpError(403, { detail: "不允許從這個網站連線" });
}

/**
 * 握手成功的回應。外層的 wrap 看到的狀態碼是 101，全部結束後才由 createApp 升級。
 * Response 不能用 101 建立，所以覆寫 status。被 wrap 換成別的 Response 時不會升級。
 */
export class SocketResponse extends Response {
  readonly session: Pick<Session, "handler" | "maxMessageBytes">;

  constructor(session: Pick<Session, "handler" | "maxMessageBytes">) {
    super(null);
    this.session = session;
  }

  override get status(): number {
    return 101;
  }
}

export interface Session {
  handler: (socket: Socket) => unknown;
  maxMessageBytes: number;
  /** c.signal。 */
  signal: AbortSignal;
  /** 中止 c.signal。 */
  abort: (reason: unknown) => void;
  shutdown: AbortSignal | undefined;
  logger: Logger;
  requestId: string;
}

function isTooLong(message: SocketMessage, max: number): boolean {
  if (typeof message !== "string") return message.byteLength > max;
  // 一個字元最多 3 個位元組，多數訊息不必真的計算。
  if (message.length * 3 <= max) return false;
  return message.length > max || new TextEncoder().encode(message).byteLength > max;
}

/** 執行 handler，直到它結束或連線中斷。 */
export function openSocket(transport: Transport, session: Session): Receiver {
  const { handler, maxMessageBytes: max, signal, abort, shutdown, logger, requestId } = session;
  const queue: SocketMessage[] = [];
  let queued = 0;
  let sent = 0;
  let paused = false;
  // 不會再有新的訊息。已經收到的仍會處理完。
  let ended = false;
  let gone = false;
  let wake = () => {};

  const end = () => {
    ended = true;
    wake();
  };
  const leave = (reason: string) => {
    gone = true;
    shutdown?.removeEventListener("abort", stop);
    end();
    abort(new Error(reason));
  };
  const close = (code: number, reason = "") => {
    if (gone) return;
    // 對方要讀得到關閉的回覆，暫停時收不到。
    if (paused) transport.resume?.();
    transport.close(code, reason);
    leave("連線已經關閉");
  };
  const stop = () => {
    end();
    abort(new Error("服務正在關閉"));
  };

  const socket: Socket = {
    async send(message) {
      if (!gone) await transport.send(message);
      // 用戶端收得夠快時 send 都立刻完成。偶爾讓出事件迴圈，
      // 不停傳送的 handler 才不會卡住整個程序。
      if (gone || ++sent % 128 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
    },
    close(code = 1000, reason = "") {
      if (code !== 1000 && !(Number.isInteger(code) && code >= 3000 && code <= 4999)) {
        throw new RangeError(`WebSocket 的關閉代碼要是 1000 或 3000 到 4999：${code}`);
      }
      if (new TextEncoder().encode(reason).byteLength > 123) {
        throw new RangeError("WebSocket 的關閉原因最多 123 位元組");
      }
      close(code, reason);
    },
    async *[Symbol.asyncIterator]() {
      for (;;) {
        const message = queue.shift();
        if (message !== undefined) {
          queued -= message.length;
          if (paused && queued <= max && !gone) {
            paused = false;
            transport.resume?.();
          }
          yield message;
        } else if (ended) return;
        else {
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
        }
      }
    },
  };

  const run = async () => {
    try {
      await handler(socket);
      close(shutdown?.aborted ? 1001 : 1000);
    } catch (error) {
      // 訊息不合格是用戶端的問題，和 HTTP 的 4xx 一樣不寫 log。
      const refused =
        error instanceof ValidationError || (error instanceof HttpError && error.status < 500);
      // 中止之後的失敗多半是 c.signal 造成的。
      if (!refused && !signal.aborted) logger.error("WebSocket 處理失敗", { error, requestId });
      close(refused ? 1008 : shutdown?.aborted ? 1001 : 1011);
    }
  };

  if (shutdown?.aborted) stop();
  else shutdown?.addEventListener("abort", stop, { once: true });
  // adapter 拿到 Receiver 之後才開始。
  const finished = Promise.resolve().then(run);

  return {
    finished,
    message(message) {
      if (ended) return;
      if (isTooLong(message, max)) return close(1009);
      queue.push(message);
      queued += message.length;
      wake();
      if (queued <= max || paused) return;
      if (!transport.pause) {
        // 不能暫停的平台多給一些空間，仍處理不完就放棄。
        if (queued > max * 4) close(1008, "too many pending messages");
        return;
      }
      paused = true;
      transport.pause();
    },
    closed: () => {
      if (!gone) leave("用戶端已經離線");
    },
  };
}

export function assertSocketLimits({ maxMessageBytes = 1 }: SocketLimits): void {
  if (!(maxMessageBytes >= 1 && maxMessageBytes <= maxSocketBytes)) {
    throw new RangeError(`maxMessageBytes 要是 1 到 ${maxSocketBytes}：${maxMessageBytes}`);
  }
}
