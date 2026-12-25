import { HttpError, ValidationError, type ValidationIssue } from "../request/errors.ts";
import type { InferOutput, SchemaIssue, StandardSchemaV1 } from "./standard-schema.ts";

/** 用 schema 驗證一個值。失敗時丟出 ValidationError。 */
export async function validate<S extends StandardSchemaV1>(
  schema: S,
  value: unknown,
): Promise<InferOutput<S>> {
  const result = await schema["~standard"].validate(value);
  if (result.issues === undefined) return result.value as InferOutput<S>;
  throw new ValidationError(result.issues.map(describe));
}

/** 讀取並驗證 JSON body，加進 c.body。大小上限由路由的 maxBodyBytes 決定。 */
export function body<S extends StandardSchemaV1>(schema: S) {
  return async function body(c: { request: Request }): Promise<{ body: InferOutput<S> }> {
    return { body: await validate(schema, await readJson(c.request)) };
  };
}

/**
 * 讀取並驗證表單，加進 c.form。接受 multipart/form-data 和 application/x-www-form-urlencoded。
 * 欄位是字串或 File，重複出現的名稱會是陣列。
 * 整個 body 會留在記憶體裡，大小上限由路由的 maxBodyBytes 決定。
 */
export function form<S extends StandardSchemaV1>(schema: S) {
  return async function form(c: { request: Request }): Promise<{ form: InferOutput<S> }> {
    return { form: await validate(schema, toFields(await readForm(c.request))) };
  };
}

const mediaRange = /^(\*\/\*|[\w.+-]+\/(\*|[\w.+-]+))$/;

/**
 * 檢查 Content-Type，把還沒讀取的 body 加進 c.stream。內容不會留在記憶體裡。
 * types 可以用 `image/*` 或 `*\/*`。
 */
export function stream(types: readonly string[]) {
  if (types.length === 0) throw new TypeError("stream 至少要寫一種 Content-Type");
  for (const type of types) {
    if (!mediaRange.test(type)) throw new TypeError(`stream 的 Content-Type 不合法：${type}`);
  }
  const accepted = types.map((type) => type.toLowerCase());
  return function stream(c: { request: Request }): { stream: ReadableStream<Uint8Array> } {
    const given = mediaTypeOf(c.request);
    const matches = (type: string) =>
      type === "*/*" ||
      type === given ||
      (type.endsWith("/*") && given.startsWith(type.slice(0, -1)));
    if (!accepted.some(matches)) {
      throw new HttpError(415, { detail: `Content-Type 必須是 ${types.join("、")}` });
    }
    return { stream: c.request.body ?? new Blob([]).stream() };
  };
}

/** 驗證 query string，加進 c.query。重複出現的名稱會是陣列。 */
export function query<S extends StandardSchemaV1>(schema: S) {
  return async function query(c: { request: Request }): Promise<{ query: InferOutput<S> }> {
    const { searchParams } = new URL(c.request.url);
    return { query: await validate(schema, toFields(searchParams)) };
  };
}

/** 驗證路徑參數，加進 c.pathParams。c.params 仍是原本的字串。 */
export function pathParams<S extends StandardSchemaV1>(schema: S) {
  return async function pathParams(c: { params: object }): Promise<{ pathParams: InferOutput<S> }> {
    return { pathParams: await validate(schema, c.params) };
  };
}

/** 驗證請求的 header，加進 c.headers。名稱一律是小寫，重複出現的值會以逗號合併。 */
export function headers<S extends StandardSchemaV1>(schema: S) {
  return async function headers(c: { request: Request }): Promise<{ headers: InferOutput<S> }> {
    return { headers: await validate(schema, Object.fromEntries(c.request.headers)) };
  };
}

/** 驗證 cookie，加進 c.cookies。重複出現的名稱取第一個。 */
export function cookies<S extends StandardSchemaV1>(schema: S) {
  return async function cookies(c: { request: Request }): Promise<{ cookies: InferOutput<S> }> {
    return { cookies: await validate(schema, parseCookies(c.request.headers.get("cookie") ?? "")) };
  };
}

function describe({ message, path = [] }: SchemaIssue): ValidationIssue {
  return {
    message,
    path: path.map((segment) => {
      const key = typeof segment === "object" ? segment.key : segment;
      return typeof key === "symbol" ? String(key) : key;
    }),
  };
}

/** 只出現一次的名稱是單一的值，重複的是陣列。只掃一次，欄位再多也不會變慢。 */
function toFields<T>(entries: Iterable<[string, T]>): Record<string, T | T[]> {
  const fields = new Map<string, T[]>();
  for (const [name, value] of entries) {
    const values = fields.get(name);
    if (values) values.push(value);
    else fields.set(name, [value]);
  }
  return Object.fromEntries(
    [...fields].map(([name, values]) => [name, values.length === 1 ? (values[0] as T) : values]),
  );
}

/** 瀏覽器把路徑最明確的 cookie 放在前面，所以名稱重複時取第一個。 */
function parseCookies(header: string): Record<string, string> {
  const found = new Map<string, string>();
  for (const pair of header.split(";")) {
    const separator = pair.indexOf("=");
    if (separator === -1) continue;
    const name = pair.slice(0, separator).trim();
    if (name === "" || found.has(name)) continue;
    const value = pair.slice(separator + 1).trim();
    const quoted = value.length >= 2 && value.startsWith('"') && value.endsWith('"');
    found.set(name, decodeCookie(quoted ? value.slice(1, -1) : value));
  }
  return Object.fromEntries(found);
}

/** 規格沒有規定 cookie 的編碼。不是 URL 編碼的值就維持原樣。 */
function decodeCookie(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function mediaTypeOf(request: Request): string {
  return request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
}

const multipart = "multipart/form-data";
const urlencoded = "application/x-www-form-urlencoded";

async function readForm(request: Request): Promise<[string, string | File][]> {
  const mediaType = mediaTypeOf(request);
  // 任何文字都能解析，沒有格式錯誤。
  if (mediaType === urlencoded) return [...new URLSearchParams(await request.text())];
  if (mediaType !== multipart) {
    throw new HttpError(415, { detail: `Content-Type 必須是 ${multipart} 或 ${urlencoded}` });
  }
  let data: FormData;
  try {
    data = await request.formData();
  } catch (cause) {
    // 超過上限和用戶端斷線的錯誤來自 limitStream，其他的才是格式錯誤。
    if (cause instanceof HttpError) throw cause;
    throw new HttpError(400, { detail: "multipart/form-data 格式錯誤", cause });
  }
  // 沒有選檔案的欄位，瀏覽器會送出沒有名稱的空檔案。當成沒有這個欄位。
  return [...data].filter(([, value]) => typeof value === "string" || value.name || value.size > 0);
}

async function readJson(request: Request): Promise<unknown> {
  if (!/^application\/([\w.-]+\+)?json$/.test(mediaTypeOf(request))) {
    throw new HttpError(415, { detail: "Content-Type 必須是 JSON" });
  }
  const text = await request.text();
  try {
    return JSON.parse(text);
  } catch (cause) {
    throw new HttpError(400, { detail: "JSON 格式錯誤", cause });
  }
}
