import { waitUntil } from "cloudflare:workers";
import { type Accept, type App, setClientAddress, setUpgrade } from "@soyts/core";

// 只宣告用到的部分。安裝 @cloudflare/workers-types 會和其他運行時的全域型別衝突。
interface WorkersSocket extends WebSocket {
  accept(): void;
}
declare const WebSocketPair: new () => { 0: WebSocket; 1: WorkersSocket };

function upgrade(request: Request, { headers, open }: Accept): Response {
  const { 0: client, 1: server } = new WebSocketPair();
  // 預設是 Blob。要在 accept 之前設定。
  server.binaryType = "arraybuffer";
  server.accept();
  // 平台沒有暫停接收的方法，也不提供還有多少資料沒送出。
  const receiver = open({
    send(message) {
      // 用戶端已經開始關閉，只是還沒收到 close 事件。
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
    // compatibility_date 早於 2026-04-07 時，平台不會自己回覆關閉。
    if (server.readyState === WebSocket.CLOSING) server.close();
    receiver.closed();
    // 斷線後平台就會停止程式，要求它等 handler 收尾。
    waitUntil(receiver.finished);
  };
  server.addEventListener("close", leave);
  // 用戶端沒有正常關閉就斷線時，不一定有 close 事件。
  server.addEventListener("error", leave);
  // 平台不會自己回覆子協定，沒有回覆的話瀏覽器會斷線。
  const [protocol] = (request.headers.get("sec-websocket-protocol") ?? "").split(",");
  if (protocol) headers.set("sec-websocket-protocol", protocol.trim());
  const init: ResponseInit & { webSocket: WebSocket } = { status: 101, headers, webSocket: client };
  return new Response(null, init);
}

/** 回傳 Worker 或 Durable Object 的 `fetch`。 */
export function createFetch(app: App): (request: Request) => Response | Promise<Response> {
  return (request) => {
    // 由 Cloudflare 填入，用戶端不能偽造。
    const address = request.headers.get("cf-connecting-ip");
    if (address !== null) setClientAddress(request, address);
    if (request.headers.get("upgrade")?.toLowerCase() === "websocket") {
      setUpgrade(request, (accept) => upgrade(request, accept));
    }
    return app.fetch(request);
  };
}
