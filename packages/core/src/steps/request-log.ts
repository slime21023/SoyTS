import type { Logger } from "../logger.ts";
import type { Base } from "../request/context.ts";
import { toProblemResponse } from "../request/errors.ts";
import { clientGone } from "../request/limits.ts";
import type { Wrap } from "../request/pipeline.ts";

export interface RequestLogOptions {
  logger?: Logger;
}

/**
 * Logs every request. Usually goes in `group("/", …)`.
 *
 * It leaves out the query string, headers, and body. `durationMs` ends when the response is ready
 * and doesn't include streaming. If a request fails because the client disconnected, the status is
 * logged as 499, to keep it apart from server errors.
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
        logger.info("Request completed", {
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
