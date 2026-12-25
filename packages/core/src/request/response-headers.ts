import { getRequestId, requestIdHeader } from "./request-id.ts";

/**
 * Copies the response before changing its headers, because a handler might use the same Response
 * again. A body can be sent only once, so reusing a Response that has one throws an error.
 */
export function editHeaders(response: Response, edit: (headers: Headers) => void): Response {
  if (!(response instanceof Response)) throw new TypeError("A handler must return a Response");
  if (response.status === 0) throw new TypeError("A handler can't return Response.error()");
  // The constructor can't copy a 1xx, such as a WebSocket upgrade on Workers.
  if (response.status < 200) return response;
  if (response.bodyUsed || response.body?.locked) {
    throw new TypeError(
      "The body of this Response was already read or sent. Create a new Response for each request",
    );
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
