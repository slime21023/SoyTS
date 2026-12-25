import { waitUntil } from "cloudflare:workers";
import type { App } from "@soyts/core";
import { type Accept, isWebSocketRequest, serve } from "@soyts/core/host";

// Declares only what's used. The global types of @cloudflare/workers-types conflict with those of
// the other runtimes.
interface WorkersSocket extends WebSocket {
  accept(): void;
}
declare const WebSocketPair: new () => { 0: WebSocket; 1: WorkersSocket };

function upgrade(request: Request, { headers, open }: Accept): Response {
  const { 0: client, 1: server } = new WebSocketPair();
  // The default is Blob. Set this before accept().
  server.binaryType = "arraybuffer";
  server.accept();
  // The platform can't pause receiving, and it doesn't say how much data is unsent.
  const receiver = open({
    send(message) {
      // The client has started to close, but the close event hasn't arrived yet.
      if (server.readyState !== WebSocket.OPEN) return undefined;
      server.send(message as string | Uint8Array<ArrayBuffer>);
      return undefined;
    },
    close: (code, reason) => server.close(code, reason),
  });
  server.addEventListener("message", ({ data }) => {
    receiver.message(typeof data === "string" ? data : new Uint8Array(data as ArrayBuffer));
  });
  const leave = () => {
    // With a compatibility_date before 2026-04-07, the platform doesn't answer a close by itself.
    if (server.readyState === WebSocket.CLOSING) server.close();
    receiver.closed();
    // The platform stops the code after a disconnect. Ask it to wait until the handler has cleaned
    // up.
    waitUntil(receiver.finished);
  };
  server.addEventListener("close", leave);
  // A client that disappears without closing doesn't always cause a close event.
  server.addEventListener("error", leave);
  // The platform doesn't answer a subprotocol by itself, and browsers disconnect without an answer.
  const [protocol] = (request.headers.get("sec-websocket-protocol") ?? "").split(",");
  if (protocol) headers.set("sec-websocket-protocol", protocol.trim());
  const init: ResponseInit & { webSocket: WebSocket } = { status: 101, headers, webSocket: client };
  return new Response(null, init);
}

/**
 * Returns the `fetch` of a Worker or Durable Object. It connects the app to WebSocket and the
 * client's address.
 */
export function createFetch(app: App): (request: Request) => Response | Promise<Response> {
  return (request) =>
    serve(app, request, {
      // Set by Cloudflare. Clients can't fake it.
      clientAddress: request.headers.get("cf-connecting-ip") ?? undefined,
      // The platform doesn't announce that it's about to stop.
      shutdown: undefined,
      upgrade: isWebSocketRequest(request) ? (accept) => upgrade(request, accept) : undefined,
    });
}
