const header = "x-request-id";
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
    const incoming = request.headers.get(header);
    id = incoming !== null && accepted.test(incoming) ? incoming : crypto.randomUUID();
    ids.set(request, id);
  }
  return id;
}

/** 在回應加上 X-Request-ID。複製一份，因為 handler 可能重複使用同一個 Response。 */
export function withRequestId(request: Request, response: Response): Response {
  // 1xx（例如 Workers 的 WebSocket 升級）無法用建構子複製。
  if (response.status < 200) return response;
  const headers = new Headers(response.headers);
  headers.set(header, getRequestId(request));
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
