export const requestIdHeader = "x-request-id";
// Accept only simple values, so that nobody can write arbitrary text to the log and the response.
const accepted = /^[\w.:-]{1,128}$/;
const ids = new WeakMap<Request, string>();

/**
 * Returns the request ID. A valid X-Request-ID on the request is kept, and otherwise a new one is
 * created. The client can choose that value, so use it for finding log entries and never for trust.
 */
export function getRequestId(request: Request): string {
  let id = ids.get(request);
  if (id === undefined) {
    const incoming = request.headers.get(requestIdHeader);
    id = incoming !== null && accepted.test(incoming) ? incoming : crypto.randomUUID();
    ids.set(request, id);
  }
  return id;
}
