import type { Logger } from "../logger.ts";
import type { Base } from "../request/context.ts";
import { toProblemResponse } from "../request/errors.ts";
import { clientGone } from "../request/limits.ts";
import type { Wrap } from "../request/pipeline.ts";

export interface RequestLogOptions {
  logger?: Logger;
}

/**
 * 每個請求記一筆 log，通常放在 group("/", …)。
 * 不記 query string、header 和 body。durationMs 算到回應產生為止，不含串流傳送。
 * 用戶端先離線而失敗的請求記成 499，不和伺服器錯誤混在一起。
 */
export function requestLog({ logger = console }: RequestLogOptions = {}): Wrap<Base> {
  return {
    async around(c, next) {
      const start = performance.now();
      let status = 500;
      try {
        const response = await next();
        status = response.status;
        return response;
      } catch (error) {
        status = toProblemResponse(error).status;
        if (status >= 500 && clientGone(c.signal)) status = 499;
        throw error;
      } finally {
        logger.info("請求完成", {
          requestId: c.requestId,
          method: c.request.method,
          path: new URL(c.request.url).pathname,
          route: c.route,
          clientAddress: c.clientAddress,
          status,
          durationMs: Math.round((performance.now() - start) * 10) / 10,
        });
      }
    },
  };
}
