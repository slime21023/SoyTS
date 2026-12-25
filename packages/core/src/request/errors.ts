export interface HttpErrorOptions {
  /** Explanation for the client. */
  detail?: string;
  /** URI of the kind of error. Defaults to about:blank. */
  type?: string;
  /**
   * Extra fields in the response. They have to be serializable as JSON. A BigInt becomes a string.
   * If anything else can't be serialized, all extra fields are left out.
   */
  extensions?: Record<string, unknown>;
  headers?: HeadersInit;
  /** Written to the log and never sent to the client. */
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

/** Status codes that redirect. Other 3xx codes don't ask the client to go to another address. */
const redirects = [301, 302, 303, 307, 308];

export interface ValidationIssue {
  message: string;
  path: (string | number)[];
}

/** Data doesn't match its schema. If it's thrown during a request, the client gets a 422. */
export class ValidationError extends Error {
  override readonly name = "ValidationError";
  declare readonly issues: readonly ValidationIssue[];

  constructor(issues: readonly ValidationIssue[]) {
    const fields = [...new Set(issues.map(({ path }) => path.join(".") || "(the whole value)"))];
    // List only the names of the fields. A library's message can contain the value, such as a
    // password from the configuration.
    super(`Data doesn't match the schema: ${fields.join(", ")}`);
    // Not enumerable, so that printing an uncaught exception doesn't print the contents.
    Object.defineProperty(this, "issues", { value: issues });
  }
}

/**
 * Ends the request with this response. For a redirect, use 301, 302, 303, 307, or 308 and add a
 * `location` header.
 *
 * An error with a 5xx status is logged, and one with a 4xx status isn't.
 */
export class HttpError extends Error {
  override readonly name = "HttpError";
  readonly status: number;
  readonly detail: string | undefined;
  readonly type: string;
  readonly extensions: Record<string, unknown>;
  readonly headers: HeadersInit | undefined;

  constructor(status: number, options: HttpErrorOptions = {}) {
    // An invalid header throws here, not when the response is created.
    const headers = new Headers(options.headers);
    const redirect = redirects.includes(status);
    if (!redirect && (!Number.isInteger(status) || status < 400 || status > 599)) {
      throw new RangeError(
        `The status of an HttpError must be from 400 to 599 or a redirect: ${status}`,
      );
    }
    if (redirect && !headers.has("location")) {
      throw new TypeError(`An HttpError with the status ${status} needs a location header`);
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
 * Converts an error to a problem+json response as defined in RFC 9457. A redirect has only headers
 * and no body. Anything except an HttpError or ValidationError becomes a 500 without details.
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
    // A problem with the extra fields must not change the status or make the response fail.
    body = JSON.stringify(standard);
  }
  return new Response(body, { status: problem.status, headers });
}

function toHttpError(error: unknown): HttpError {
  if (error instanceof HttpError) return error;
  if (error instanceof ValidationError) {
    return new HttpError(422, {
      detail: "Data doesn't match the schema",
      extensions: { errors: error.issues },
    });
  }
  return new HttpError(500);
}
