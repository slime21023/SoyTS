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

/** Handles one request: picks the route, runs the steps and handler, and converts errors. */
export async function respond(
  { resolve, defaults, logger }: Responder,
  original: Request,
  { clientAddress, shutdown, upgrade }: Connection,
): Promise<Response> {
  const path = canonicalPath(pathOf(original.url));
  // Match before creating the request, because the route decides the limits.
  const { endpoint, params } = resolve(original.method, path);
  const limits = { ...defaults, ...endpoint.limits };
  const { request, signal, abort, deadline, clear } = limitRequest(original, limits);
  // Leave out the query string, because it often contains tokens.
  const logError = (message: string, error: unknown) =>
    logger.error(message, {
      error,
      requestId: getRequestId(request),
      method: request.method,
      path: path ?? "(invalid)",
    });
  setExchange(request, {
    shutdown,
    abort,
    logError: (error) => logError("Failed to send response", error),
  });

  const c = {
    request,
    params,
    // Not request.signal, because on Node.js it never aborts once the Request is garbage collected.
    signal,
    route: endpoint.route,
    requestId: getRequestId(request),
    clientAddress: plainAddress(clientAddress),
  };
  // If the declared length is already too large, don't wait for the handler to read the body.
  const precheck = () => {
    if (Number(request.headers.get("content-length") ?? 0) > limits.maxBodyBytes) {
      throw bodyTooLarge(limits.maxBodyBytes);
    }
  };

  const { steps, handler } = endpoint;
  const chain: Chain = { steps, handler, precheck, deadline };
  let response: Response;
  // Set if the request failed, even if a wrap turned the error into a response.
  let failure: Chain["failure"];
  try {
    // If a wrap itself is stuck, this level responds.
    response = await until(() => run(chain, c), deadline, { yieldFirst: true });
    failure = chain.failure;
    if (response instanceof SocketResponse) {
      if (!upgrade)
        throw new HttpError(501, { detail: "This platform doesn't support WebSocket yet" });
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
  // A 4xx is the client's problem, so it isn't logged. A failure after the client disconnected
  // isn't the server's fault either.
  if (failure && response.status >= 500 && !clientGone(signal)) {
    logError("Request failed", failure.error);
  }
  if (request.method !== "HEAD") return response;
  // HEAD has no body. Cancel the stream, or its source would never stop.
  response.body?.cancel().catch(() => {});
  return new Response(null, response);
}
