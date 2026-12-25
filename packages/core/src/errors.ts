export interface HttpErrorOptions {
  /** 給用戶端看的說明。 */
  detail?: string;
  /** 錯誤類型的 URI。省略時是 about:blank。 */
  type?: string;
  /** 回應裡的額外欄位，要能轉成 JSON。BigInt 會寫成字串，無法轉換時整組省略。 */
  extensions?: Record<string, unknown>;
  headers?: HeadersInit;
  /** 只寫進 log，不回給用戶端。 */
  cause?: unknown;
}

export const titles: Readonly<Record<number, string>> = {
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

/** 轉址用的狀態碼。其他 3xx 不代表要用戶端換網址。 */
const redirects = [301, 302, 303, 307, 308];

export interface ValidationIssue {
  message: string;
  path: (string | number)[];
}

/** 資料不符合 schema。在請求裡丟出時轉成 422。 */
export class ValidationError extends Error {
  override readonly name = "ValidationError";
  declare readonly issues: readonly ValidationIssue[];

  constructor(issues: readonly ValidationIssue[]) {
    const fields = [...new Set(issues.map(({ path }) => path.join(".") || "(整筆資料)"))];
    // 訊息只列欄位名稱。函式庫的說明可能帶有收到的值，例如設定裡的密碼。
    super(`資料不符合格式：${fields.join("、")}`);
    // 不可列舉，未捕捉的例外印出時才不會把內容一起印出來。
    Object.defineProperty(this, "issues", { value: issues });
  }
}

/** 中止請求並決定回應。轉址用 301、302、303、307、308，要附上 location。 */
export class HttpError extends Error {
  override readonly name = "HttpError";
  readonly status: number;
  readonly detail: string | undefined;
  readonly type: string;
  readonly extensions: Record<string, unknown>;
  readonly headers: HeadersInit | undefined;

  constructor(status: number, options: HttpErrorOptions = {}) {
    // 不合法的 header 在建立時就丟出錯誤，不等到產生回應。
    const headers = new Headers(options.headers);
    const redirect = redirects.includes(status);
    if (!redirect && (!Number.isInteger(status) || status < 400 || status > 599)) {
      throw new RangeError(`HttpError 的狀態碼要在 400 到 599 之間，或是轉址：${status}`);
    }
    if (redirect && !headers.has("location")) {
      throw new TypeError(`HttpError ${status} 要附上 location header`);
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
 * 轉成 RFC 9457 的 problem+json 回應。轉址只有 header，沒有 body。
 * HttpError 與 ValidationError 以外的值一律當成 500，不帶任何細節。
 */
export function toProblemResponse(error: unknown): Response {
  const problem = toHttpError(error);
  const headers = new Headers(problem.headers);
  if (problem.status < 400) return new Response(null, { status: problem.status, headers });
  headers.set("content-type", "application/problem+json");
  const standard = {
    type: problem.type,
    title: titles[problem.status] ?? "Error",
    status: problem.status,
    detail: problem.detail,
  };
  let body: string;
  try {
    body = JSON.stringify({ ...problem.extensions, ...standard }, (_key, value) =>
      typeof value === "bigint" ? value.toString() : value,
    );
  } catch {
    // 額外欄位有問題，不可以改變狀態碼或讓回應失敗。
    body = JSON.stringify(standard);
  }
  return new Response(body, { status: problem.status, headers });
}

function toHttpError(error: unknown): HttpError {
  if (error instanceof HttpError) return error;
  if (error instanceof ValidationError) {
    return new HttpError(422, {
      detail: "資料不符合格式",
      extensions: { errors: error.issues },
    });
  }
  return new HttpError(500);
}
