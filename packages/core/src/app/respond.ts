import type { Logger } from "../logger.ts";
import { HttpError, toProblemResponse } from "../request/errors.ts";
import { setExchange } from "../request/exchange.ts";
import { bodyTooLarge, clientGone, type Limits, limitRequest, until } from "../request/limits.ts";
import { type Chain, run } from "../request/pipeline.ts";
import { getRequestId, requestIdHeader } from "../request/request-id.ts";
import { withDefaultHeaders } from "../request/response-headers.ts";
import { openSocket, SocketResponse } from "../responses/socket.ts";
import { canonicalPath, pathOf } from "../router/path.ts";
import type { Resolve } from "./assemble.ts";
import { type Connection, plainAddress } from "./connection.ts";

export interface Responder {
  resolve: Resolve;
  defaults: Limits;
  logger: Logger;
}

/** 處理一個請求：選出路由、執行步驟和 handler、轉換錯誤。 */
export async function respond(
  { resolve, defaults, logger }: Responder,
  original: Request,
  { clientAddress, shutdown, upgrade }: Connection,
): Promise<Response> {
  const path = canonicalPath(pathOf(original.url));
  // 比對要在建立 request 之前，才知道套用哪一組限制。
  const { endpoint, params } = resolve(original.method, path);
  const limits = { ...defaults, ...endpoint.limits };
  const { request, signal, abort, deadline, clear } = limitRequest(original, limits);
  // 不記完整網址，query string 常帶 token。
  const logError = (message: string, error: unknown) =>
    logger.error(message, {
      error,
      requestId: getRequestId(request),
      method: request.method,
      path: path ?? "(不合法)",
    });
  setExchange(request, {
    shutdown,
    abort,
    logError: (error) => logError("回應傳送失敗", error),
  });

  const c = {
    request,
    params,
    // 不用 request.signal：在 Node 上，Request 被回收後它就不會再中止。
    signal,
    route: endpoint.route,
    requestId: getRequestId(request),
    clientAddress: plainAddress(clientAddress),
  };
  // 宣告的長度已經超過就不必等 handler 去讀。
  const precheck = () => {
    if (Number(request.headers.get("content-length") ?? 0) > limits.maxBodyBytes) {
      throw bodyTooLarge(limits.maxBodyBytes);
    }
  };

  const { steps, handler } = endpoint;
  const chain: Chain = { steps, handler, precheck, deadline };
  let response: Response;
  // 有值代表請求失敗過，包含已經被 wrap 轉成回應的錯誤。
  let failure: Chain["failure"];
  try {
    // wrap 自己卡住時由這一層回應。
    response = await until(() => run(chain, c), deadline, { yieldFirst: true });
    failure = chain.failure;
    if (response instanceof SocketResponse) {
      if (!upgrade) throw new HttpError(501, { detail: "這個平台還不支援 WebSocket" });
      const { requestId } = c;
      const session = { ...response.session, signal, abort, shutdown, logger, requestId };
      return upgrade({
        headers: new Headers({ [requestIdHeader]: requestId }),
        open: (transport) => openSocket(transport, session),
      });
    }
    response = withDefaultHeaders(request, response);
  } catch (error) {
    response = withDefaultHeaders(request, toProblemResponse(error));
    failure = { error };
  } finally {
    clear();
  }
  // 4xx 是用戶端的問題，不寫 log。用戶端先離線造成的失敗也不是伺服器的錯誤。
  if (failure && response.status >= 500 && !clientGone(signal)) {
    logError("請求處理失敗", failure.error);
  }
  if (request.method !== "HEAD") return response;
  // HEAD 沒有 body，串流要取消，否則來源不會停。
  response.body?.cancel().catch(() => {});
  return new Response(null, response);
}
