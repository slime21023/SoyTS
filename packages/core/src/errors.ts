export interface HttpErrorOptions {
  /** 給用戶端看的說明。 */
  detail?: string;
  /** 錯誤類型的 URI。省略時是 about:blank。 */
  type?: string;
  /** 回應裡的額外欄位。 */
  extensions?: Record<string, unknown>;
  headers?: HeadersInit;
  /** 只寫進 log，不回給用戶端。 */
  cause?: unknown;
}

const titles: Record<number, string> = {
  400: "Bad Request",
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not Found",
  405: "Method Not Allowed",
  409: "Conflict",
  413: "Content Too Large",
  415: "Unsupported Media Type",
  422: "Unprocessable Content",
  429: "Too Many Requests",
  500: "Internal Server Error",
  501: "Not Implemented",
  502: "Bad Gateway",
  503: "Service Unavailable",
  504: "Gateway Timeout",
};

export class HttpError extends Error {
  override readonly name = "HttpError";
  readonly status: number;
  readonly detail: string | undefined;
  readonly type: string;
  readonly extensions: Record<string, unknown>;
  readonly headers: HeadersInit | undefined;

  constructor(status: number, options: HttpErrorOptions = {}) {
    if (!Number.isInteger(status) || status < 400 || status > 599) {
      throw new RangeError(`HttpError 的狀態碼要在 400 到 599 之間：${status}`);
    }
    super(options.detail ?? titles[status] ?? "Error", { cause: options.cause });
    this.status = status;
    this.detail = options.detail;
    this.type = options.type ?? "about:blank";
    this.extensions = options.extensions ?? {};
    this.headers = options.headers;
  }
}

/**
 * 轉成 RFC 9457 的 problem+json 回應。
 * 不是 HttpError 的值一律當成 500，不帶任何細節。
 */
export function toProblemResponse(error: unknown): Response {
  const problem = error instanceof HttpError ? error : new HttpError(500);
  const headers = new Headers(problem.headers);
  headers.set("content-type", "application/problem+json");
  const body = {
    ...problem.extensions,
    type: problem.type,
    title: titles[problem.status] ?? "Error",
    status: problem.status,
    detail: problem.detail,
  };
  return new Response(JSON.stringify(body), { status: problem.status, headers });
}
