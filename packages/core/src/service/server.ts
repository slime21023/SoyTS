import type { Logger } from "../logger.ts";
import type { Lifecycle } from "./lifecycle.ts";

/** The HTTP server that an adapter creates. `run` starts it after all parts. */
export interface Server extends Lifecycle {
  /** Available only after `start`. */
  readonly url: URL;
  start(signal?: AbortSignal): Promise<void>;
  /**
   * Stops accepting connections and waits for running requests. When `signal` aborts, it cuts the
   * remaining connections.
   */
  stop(signal?: AbortSignal): Promise<void>;
}

export interface ServeOptions {
  /** With 0, the system picks a free port. */
  port: number;
  /** Address to listen on. Defaults to all interfaces. */
  hostname?: string;
  /** Receives errors from outside the app. Defaults to `console`. */
  logger?: Logger;
}

// A host name or [IPv6], with an optional port. Other characters could change the path of the URL
// it becomes part of.
const validHost = /^(\[[0-9a-fA-F:.]+\]|[\w.-]+)(:\d{1,5})?$/;

export const isValidHost = (host: string): boolean => validHost.test(host);

/** Request doesn't support these methods, so the adapter has to return 501. */
export const unsupportedMethods: ReadonlySet<string> = new Set(["CONNECT", "TRACE", "TRACK"]);

/** When listening on all interfaces, report localhost, which can be opened directly. */
export function serverUrl(hostname: string | undefined, port: number): URL {
  const all = hostname === undefined || hostname === "0.0.0.0" || hostname === "::";
  const host = all ? "localhost" : hostname.includes(":") ? `[${hostname}]` : hostname;
  return new URL(`http://${host}:${port}/`);
}
