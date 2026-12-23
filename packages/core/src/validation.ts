import { HttpError, ValidationError, type ValidationIssue } from "./errors.ts";
import type { Middleware } from "./middleware.ts";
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

/** 讀取並驗證 JSON body，以 context.body 交給 handler。大小上限由路由的 maxBodyBytes 決定。 */
export function validateBody<S extends StandardSchemaV1>(
  schema: S,
): Middleware<{ body: InferOutput<S> }> {
  return async (request, next) => {
    const body = await validate(schema, await readJson(request));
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
