import type { Logger } from "../logger.ts";
import { HttpError, ValidationError } from "../request/errors.ts";

/** Text messages are strings, and binary messages are Uint8Array. */
export type SocketMessage = string | Uint8Array;

/**
 * A WebSocket connection. Read messages in order with `for await`. The loop ends when the
 * connection does.
 */
export interface Socket extends AsyncIterable<SocketMessage> {
  /**
   * Sends a message, and resolves when there's room for more. Wait for it before you send the next
   * one, so that you don't get ahead of the client. After the connection has ended, it does nothing
   * and doesn't throw.
   */
  send(message: SocketMessage): Promise<void>;
  /** Closes the connection. `code` is 1000 or from 3000 to 4999. */
  close(code?: number, reason?: string): void;
}

export interface SocketLimits {
  /**
   * Websites whose pages may connect, such as `["https://app.example.com"]`. Pages from the same
   * host always can.
   *
   * Browsers don't apply CORS to WebSocket but do send cookies, so other websites are rejected by
   * default.
   */
  origins?: "*" | readonly string[];
  /** Largest message in bytes. Defaults to 1 MiB, and can be up to 16 MiB. */
  maxMessageBytes?: number;
}

/**
 * Every adapter has to accept messages of this size. It also cuts a connection with more unsent
 * data than this.
 */
export const maxSocketBytes = 16 * 1024 * 1024;

/** The connection, provided by the adapter. */
export interface Transport {
  /**
   * Returns a promise if the buffer is full. It resolves when there's room or the connection has
   * ended.
   */
  send(message: SocketMessage): Promise<void> | undefined;
  close(code: number, reason: string): void;
  /**
   * Pauses and resumes receiving. Leave both out if the platform can't do it. Connections that
   * can't keep up are closed then.
   */
  pause?(): void;
  resume?(): void;
}

/** Events of the connection, called by the adapter. */
export interface Receiver {
  message(message: SocketMessage): void;
  /** The connection has ended, for any reason. */
  closed(): void;
  /**
   * Resolves when the handler has finished, and never rejects. If the platform stops the code after
   * a disconnect, wait for this.
   */
  readonly finished: Promise<void>;
}

/** What createApp gives the adapter once all steps have passed. */
export interface Accept {
  /** Headers to add to the 101 response. */
  headers: Headers;
  /** Call it once, when the connection is ready. */
  open(transport: Transport): Receiver;
}

/** Upgrades the request to WebSocket and returns the result for `app.serve`. Throws if it can't. */
export type Upgrade = (accept: Accept) => Response;

export function isWebSocketRequest(request: Request): boolean {
  return request.headers.get("upgrade")?.toLowerCase() === "websocket";
}

/** Checks that the handshake is valid and comes from an allowed website. */
export function checkHandshake(request: Request, origins: "*" | readonly string[]): void {
  const { headers, method, url } = request;
  if (method !== "GET" || !isWebSocketRequest(request)) {
    throw new HttpError(426, {
      detail: "This path accepts only WebSocket",
      headers: { upgrade: "websocket", connection: "Upgrade" },
    });
  }
  if (headers.get("sec-websocket-version") !== "13") {
    throw new HttpError(426, {
      detail: "Only WebSocket version 13 is supported",
      headers: { upgrade: "websocket", connection: "Upgrade", "sec-websocket-version": "13" },
    });
  }
  if (!/^[A-Za-z\d+/]{22}==$/.test(headers.get("sec-websocket-key") ?? "")) {
    throw new HttpError(400, { detail: "Invalid Sec-WebSocket-Key" });
  }
  const origin = headers.get("origin");
  // Without an Origin, the client isn't a browser. A guard checks who it is.
  if (origin === null || origins === "*" || origins.includes(origin)) return;
  // Compare only the host, because the protocol can be wrong behind a proxy.
  if (URL.canParse(origin) && new URL(origin).host === new URL(url).host) return;
  throw new HttpError(403, { detail: "Connections from this origin aren't allowed" });
}

/**
 * The response to a successful handshake. Outer wraps see the status 101, and createApp upgrades
 * after they finish. A Response can't be created with 101, so `status` is overridden. If a wrap
 * replaces the response, there's no upgrade.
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
  signal: AbortSignal;
  /** Aborts `c.signal`. */
  abort: (reason: unknown) => void;
  shutdown: AbortSignal | undefined;
  logger: Logger;
  requestId: string;
}

function isTooLong(message: SocketMessage, max: number): boolean {
  if (typeof message !== "string") return message.byteLength > max;
  // A character takes at most 3 bytes, so most messages don't need an exact count.
  if (message.length * 3 <= max) return false;
  return message.length > max || new TextEncoder().encode(message).byteLength > max;
}

/** Runs the handler until it finishes or the connection breaks. */
export function openSocket(transport: Transport, session: Session): Receiver {
  const { handler, maxMessageBytes: max, signal, abort, shutdown, logger, requestId } = session;
  const queue: SocketMessage[] = [];
  let queued = 0;
  let sent = 0;
  let paused = false;
  // No new messages will arrive. Those already received are still processed.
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
    // The other side's answer to the close can't be read while receiving is paused.
    if (paused) transport.resume?.();
    transport.close(code, reason);
    leave("The connection has closed");
  };
  const stop = () => {
    end();
    abort(new Error("The service is shutting down"));
  };

  const socket: Socket = {
    async send(message) {
      if (!gone) await transport.send(message);
      // If the client is fast, every send() resolves at once. Yield to the event loop now and then,
      // so that a handler that keeps sending doesn't block the whole process.
      if (gone || ++sent % 128 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
    },
    close(code = 1000, reason = "") {
      if (code !== 1000 && !(Number.isInteger(code) && code >= 3000 && code <= 4999)) {
        throw new RangeError(`A WebSocket close code must be 1000 or from 3000 to 4999: ${code}`);
      }
      if (new TextEncoder().encode(reason).byteLength > 123) {
        throw new RangeError("A WebSocket close reason can have at most 123 bytes");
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
      // An invalid message is the client's problem. Like a 4xx in HTTP, it isn't logged.
      const refused =
        error instanceof ValidationError || (error instanceof HttpError && error.status < 500);
      // A failure after an abort is most likely caused by c.signal.
      if (!refused && !signal.aborted)
        logger.error("WebSocket handler failed", { error, requestId });
      close(refused ? 1008 : shutdown?.aborted ? 1001 : 1011);
    }
  };

  if (shutdown?.aborted) stop();
  else shutdown?.addEventListener("abort", stop, { once: true });
  // Start only after the adapter has the Receiver.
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
        // Allow more on platforms that can't pause, and give up if the handler still can't keep up.
        if (queued > max * 4) close(1008, "too many pending messages");
        return;
      }
      paused = true;
      transport.pause();
    },
    closed: () => {
      if (!gone) leave("The client disconnected");
    },
  };
}

export function assertSocketLimits({ maxMessageBytes = 1 }: SocketLimits): void {
  if (!(maxMessageBytes >= 1 && maxMessageBytes <= maxSocketBytes)) {
    throw new RangeError(`maxMessageBytes must be from 1 to ${maxSocketBytes}: ${maxMessageBytes}`);
  }
}
