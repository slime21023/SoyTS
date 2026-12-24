import { HttpError, ValidationError, type ValidationIssue } from "./errors.ts";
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

/** 驗證 query string，加進 c.query。重複出現的名稱會是陣列。 */
export function query<S extends StandardSchemaV1>(schema: S) {
  return async function query(c: { request: Request }): Promise<{ query: InferOutput<S> }> {
    const search = new URL(c.request.url).searchParams;
    const values = Object.fromEntries(
      [...new Set(search.keys())].map((name) => {
        const all = search.getAll(name);
        return [name, all.length === 1 ? all[0] : all];
      }),
    );
    return { query: await validate(schema, values) };
  };
}

/** 驗證路徑參數，加進 c.pathParams。c.params 仍是原本的字串。 */
export function pathParams<S extends StandardSchemaV1>(schema: S) {
  return async function pathParams(c: { params: object }): Promise<{ pathParams: InferOutput<S> }> {
    return { pathParams: await validate(schema, c.params) };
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

async function readJson(request: Request): Promise<unknown> {
  const mediaType = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (!/^application\/([\w.-]+\+)?json$/.test(mediaType ?? "")) {
    throw new HttpError(415, { detail: "Content-Type 必須是 JSON" });
  }
  const text = await request.text();
  try {
    return JSON.parse(text);
  } catch (cause) {
    throw new HttpError(400, { detail: "JSON 格式錯誤", cause });
  }
}
