import { getRequestId, requestIdHeader } from "./request-id.ts";

/**
 * 複製回應再修改 header，因為 handler 可能重複使用同一個 Response。
 * 有 body 的只能送出一次，重複使用時丟出錯誤。
 */
export function editHeaders(response: Response, edit: (headers: Headers) => void): Response {
  if (!(response instanceof Response)) throw new TypeError("handler 必須回傳 Response");
  if (response.status === 0) throw new TypeError("handler 不可回傳 Response.error()");
  // 1xx（例如 Workers 的 WebSocket 升級）無法用建構子複製。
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

/** 在回應加上每個回應都要有的 header。 */
export function withDefaultHeaders(request: Request, response: Response): Response {
  return editHeaders(response, (headers) => {
    headers.set(requestIdHeader, getRequestId(request));
    // 不讓瀏覽器猜測內容類型。handler 有自己設定就保留。
    if (!headers.has("x-content-type-options")) headers.set("x-content-type-options", "nosniff");
  });
}
