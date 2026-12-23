import { getClientAddress } from "./client-address.ts";
import { toProblemResponse } from "./errors.ts";
import type { Logger } from "./logger.ts";
import type { Middleware } from "./middleware.ts";
import { getRequestId } from "./request-id.ts";

/** 比對到的路由樣式，由 createApp 記錄。 */
export const matchedRoutes = new WeakMap<Request, string>();

export interface RequestLogOptions {
  logger?: Logger;
}

/**
 * 每個請求記一筆 log 的全域 middleware。
 * 不記 query string、header 和 body。durationMs 算到回應產生為止，不含串流傳送。
 */
export function requestLog({ logger = console }: RequestLogOptions = {}): Middleware {
  return async (request, next) => {
    const start = performance.now();
    let status = 500;
    try {
      const response = await next();
      status = response.status;
      return response;
    } catch (error) {
      status = toProblemResponse(error).status;
      throw error;
    } finally {
      logger.info("請求完成", {
        requestId: getRequestId(request),
        method: request.method,
        path: new URL(request.url).pathname,
        route: matchedRoutes.get(request),
        clientAddress: getClientAddress(request),
        status,
        durationMs: Math.round((performance.now() - start) * 10) / 10,
      });
    }
  };
}
