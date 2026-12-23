export const requestIdHeader = "x-request-id";
// 只沿用格式單純的值，避免把任意內容寫進 log 和回應。
const accepted = /^[\w.:-]{1,128}$/;
const ids = new WeakMap<Request, string>();

/**
 * 取得請求 ID。請求帶了格式正確的 X-Request-ID 就沿用，否則產生一個。
 * 沿用的值由用戶端指定，只能用來追查，不能當成可信的識別。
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
