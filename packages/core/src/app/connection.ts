import type { Upgrade } from "../responses/socket.ts";

/** How the outside calls an app. It uses only the standard Request and Response. */
export interface App {
  fetch(request: Request): Response | Promise<Response>;
  /**
   * Called by adapters instead of `fetch`, to pass the client's address, shutdown, and WebSocket.
   * Without it, they call `fetch`. If you wrap the result of createApp, forward both.
   */
  serve?(request: Request, connection: Connection): Response | Promise<Response>;
}

/**
 * What an adapter knows about a connection. List every field, with undefined for what the platform
 * can't provide.
 */
export interface Connection {
  /**
   * Address of the direct connection. Don't read X-Forwarded-For, because behindProxy does that.
   */
  readonly clientAddress: string | undefined;
  /**
   * Aborts when the service starts to shut down, not when connections are cut. It only ends
   * connections that would never end by themselves, such as event streams and WebSocket. Other
   * requests run to completion.
   */
  readonly shutdown: AbortSignal | undefined;
  /** Upgrades the request to WebSocket. Needed only for requests with `Upgrade: websocket`. */
  readonly upgrade: Upgrade | undefined;
}

/** Used when `app.fetch` is called directly. */
export const noConnection: Connection = {
  clientAddress: undefined,
  shutdown: undefined,
  upgrade: undefined,
};

/**
 * Passes a request and its connection to the app. An app that doesn't come from createApp might
 * have only `fetch`.
 */
export function serve(
  app: App,
  request: Request,
  connection: Connection,
): Response | Promise<Response> {
  return app.serve ? app.serve(request, connection) : app.fetch(request);
}

/** When a server listens on both protocols, IPv4 looks like ::ffff:127.0.0.1. */
export function plainAddress(address: string | undefined): string | undefined {
  return address?.replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, "");
}
