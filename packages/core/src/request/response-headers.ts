import { getRequestId, requestIdHeader } from "./request-id.ts";

/**
 * Copies the response before changing its headers, because a handler might use the same Response
 * again. A body can be sent only once, so reusing a Response that has one throws an error.
 */
export function editHeaders(response: Response, edit: (headers: Headers) => void): Response {
  if (!(response instanceof Response)) throw new TypeError("handler 必須回傳 Response");
  if (response.status === 0) throw new TypeError("handler 不可回傳 Response.error()");
  // The constructor can't copy a 1xx, such as a WebSocket upgrade on Workers.
  if (response.status < 200) return response;
  if (response.bodyUsed || response.body?.locked) {
    throw new TypeError("這個 Response 的 body 已經讀取或送出過，每次請求要建立新的 Response");
  }
  const headers = new Headers(response.headers);
  edit(headers);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/** Adds the headers that every response has. */
export function withDefaultHeaders(request: Request, response: Response): Response {
  return editHeaders(response, (headers) => {
    headers.set(requestIdHeader, getRequestId(request));
    // Keep browsers from guessing the content type. A value set by the handler stays.
    if (!headers.has("x-content-type-options")) headers.set("x-content-type-options", "nosniff");
  });
}
