import { HttpError } from "./errors.ts";
import type { Middleware } from "./middleware.ts";
import type { InferOutput, SchemaIssue, StandardSchemaV1 } from "./standard-schema.ts";

const defaultMaxBytes = 1024 * 1024;

export interface ValidateBodyOptions {
  /** body 的位元組上限，預設 1 MiB。 */
  maxBytes?: number;
}

/** 用 schema 驗證一個值。失敗時丟出 422 的 HttpError。 */
export async function validate<S extends StandardSchemaV1>(
  schema: S,
  value: unknown,
): Promise<InferOutput<S>> {
  const result = await schema["~standard"].validate(value);
  if (result.issues === undefined) return result.value as InferOutput<S>;
  throw new HttpError(422, {
    detail: "資料不符合格式",
    extensions: { errors: result.issues.map(describe) },
  });
}

/** 讀取並驗證 JSON body，以 context.body 交給 handler。 */
export function validateBody<S extends StandardSchemaV1>(
  schema: S,
  { maxBytes = defaultMaxBytes }: ValidateBodyOptions = {},
): Middleware<{ body: InferOutput<S> }> {
  return async (request, next) => {
    const body = await validate(schema, await readJson(request, maxBytes));
    return await next({ body });
  };
}

/** 驗證 query string，以 context.query 交給 handler。重複出現的名稱會是陣列。 */
export function validateQuery<S extends StandardSchemaV1>(
  schema: S,
): Middleware<{ query: InferOutput<S> }> {
  return async (request, next) => {
    const search = new URL(request.url).searchParams;
    const values = Object.fromEntries(
      [...new Set(search.keys())].map((name) => {
        const all = search.getAll(name);
        return [name, all.length === 1 ? all[0] : all];
      }),
    );
    return await next({ query: await validate(schema, values) });
  };
}

function describe({ message, path = [] }: SchemaIssue) {
  return {
    message,
    path: path.map((segment) => {
      const key = typeof segment === "object" ? segment.key : segment;
      return typeof key === "symbol" ? String(key) : key;
    }),
  };
}

async function readJson(request: Request, maxBytes: number): Promise<unknown> {
  const mediaType = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (!/^application\/([\w.-]+\+)?json$/.test(mediaType ?? "")) {
    throw new HttpError(415, { detail: "Content-Type 必須是 JSON" });
  }
  const text = await readText(request, maxBytes);
  try {
    return JSON.parse(text);
  } catch (cause) {
    throw new HttpError(400, { detail: "JSON 格式錯誤", cause });
  }
}

/** 邊讀邊計算大小，不信任 Content-Length。 */
async function readText(request: Request, maxBytes: number): Promise<string> {
  const tooLarge = () => new HttpError(413, { detail: `body 超過 ${maxBytes} 位元組` });
  if (Number(request.headers.get("content-length") ?? 0) > maxBytes) throw tooLarge();
  if (request.body === null) return "";

  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > maxBytes) {
      // 不呼叫 cancel()：有些運行時會直接斷線，用戶端就收不到 413。
      reader.releaseLock();
      throw tooLarge();
    }
    text += decoder.decode(value, { stream: true });
  }
}
