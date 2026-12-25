import type { RouteInfo } from "./app/assemble.ts";
import type { AssembledApp } from "./app/create-app.ts";
import type { SecurityScheme, SecuritySchemes } from "./app/security.ts";
import { titles } from "./request/errors.ts";
import type { StandardSchemaV1 } from "./steps/standard-schema.ts";

type Json = Record<string, unknown>;

/** 請求的 schema 取驗證前的格式（input），回應取驗證後的（output）。 */
export type ConvertSchema = (schema: StandardSchemaV1, direction: "input" | "output") => object;

export interface OpenApiOptions {
  info: { title: string; version: string; description?: string };
  /**
   * 把 schema 轉成 JSON Schema 2020-12。
   * 省略時使用 Standard JSON Schema，驗證工具沒有內建時才需要提供。
   */
  convert?: ConvertSchema;
}

/** 一般物件，要加上 servers 就展開後自己補。 */
export interface OpenApiDocument {
  openapi: string;
  info: OpenApiOptions["info"];
  paths: Record<string, Record<string, object>>;
  components: {
    schemas: Record<string, object>;
    securitySchemes?: Record<string, SecurityScheme>;
  };
}

/** OpenAPI 3.1 能表達的方法。 */
const methods = ["GET", "PUT", "POST", "DELETE", "OPTIONS", "HEAD", "PATCH", "TRACE"];

/** 這些 header 要用各自的方式描述。前三個寫成參數時，OpenAPI 規定要忽略。 */
const describedElsewhere: Record<string, string> = {
  accept: "回應的格式寫在 responses",
  authorization: "登入方式在 guard 用 describeSecurity 標明",
  "content-type": "請求的格式用 .body、.form 或 .stream 宣告",
  cookie: "cookie 用 .cookies 宣告",
};

const successes: Record<number, string> = {
  200: "OK",
  201: "Created",
  202: "Accepted",
  204: "No Content",
};

/** toProblemResponse 的輸出。 */
const problem = {
  type: "object",
  properties: {
    type: { type: "string" },
    title: { type: "string" },
    status: { type: "integer" },
    detail: { type: "string" },
  },
  required: ["type", "title", "status"],
};

const validationProblem = extend(
  {
    type: "object",
    properties: {
      errors: {
        type: "array",
        items: {
          type: "object",
          properties: {
            message: { type: "string" },
            path: { type: "array", items: { type: ["string", "number"] } },
          },
          required: ["message", "path"],
        },
      },
    },
    required: ["errors"],
  },
  {},
);

/**
 * 從組裝好的 app 產生 OpenAPI 3.1 文件。只在開發與建置時執行，不必放進執行檔。
 * 無法表達的路由或 schema 會丟出錯誤，不會略過。
 */
export function openapi(
  app: Pick<AssembledApp, "routes">,
  { info, convert = standardJsonSchema }: OpenApiOptions,
): OpenApiDocument {
  const components = createComponents();
  components.schemas.Problem = problem;
  const paths: OpenApiDocument["paths"] = {};
  const shapes = new Map<string, string>();
  const securitySchemes: Record<string, SecurityScheme> = {};

  for (const route of app.routes) {
    if (route.options.hidden) continue;
    const label = `${route.method} ${route.path}`;
    try {
      const path = pathTemplate(route);
      // OpenAPI 把只有參數名稱不同的路徑視為相同。
      const shape = path.replace(/\{[^}]+\}/g, "{}");
      const known = shapes.get(shape) ?? path;
      if (known !== path) throw new Error(`參數名稱要和 ${known} 相同`);
      shapes.set(shape, path);

      collectSchemes(route.security, securitySchemes);
      const convertHere: ConvertSchema = (schema, direction) =>
        components.embed(convert(schema, direction) as Json);
      paths[path] ??= {};
      paths[path][route.method.toLowerCase()] = operation(route, convertHere, components.schemas);
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : String(cause);
      throw new Error(`${label} 無法寫成 OpenAPI：${reason}`, { cause });
    }
  }
  return {
    openapi: "3.1.1",
    info,
    paths,
    components: {
      schemas: components.schemas,
      ...(Object.keys(securitySchemes).length > 0 && { securitySchemes }),
    },
  };
}

function collectSchemes(
  security: readonly SecuritySchemes[],
  collected: Record<string, SecurityScheme>,
): void {
  for (const [name, scheme] of security.flatMap((schemes) => Object.entries(schemes))) {
    const known = collected[name] ?? scheme;
    if (JSON.stringify(known) !== JSON.stringify(scheme)) {
      throw new Error(`登入方式 ${name} 有兩種不同的內容`);
    }
    collected[name] = scheme;
  }
}

/** 每個 guard 選一種登入方式的所有組合。陣列的各項擇一，同一項裡的都要符合。 */
function requirements(security: readonly SecuritySchemes[]): Record<string, string[]>[] {
  return security.reduce<Record<string, string[]>[]>(
    (combined, schemes) =>
      combined.flatMap((item) => Object.keys(schemes).map((name) => ({ ...item, [name]: [] }))),
    [{}],
  );
}

function standardJsonSchema(schema: StandardSchemaV1, direction: "input" | "output"): object {
  const { vendor, jsonSchema } = schema["~standard"] as StandardSchemaV1["~standard"] & {
    jsonSchema?: Record<typeof direction, (options: { target: string }) => object>;
  };
  if (!jsonSchema) throw new Error(`${vendor} 沒有內建 JSON Schema 轉換，要提供 convert`);
  return jsonSchema[direction]({ target: "draft-2020-12" });
}

function pathTemplate({ method, path }: RouteInfo): string {
  if (!methods.includes(method)) throw new Error("OpenAPI 3.1 不支援這個方法");
  if (path.includes("/*")) throw new Error("OpenAPI 不支援 * 參數。不列入文件就加上 hidden");
  return path.replace(/\/:([^/]+)/g, "/{$1}");
}

function operation(
  { path, schemas, options, security }: RouteInfo,
  convert: ConvertSchema,
  components: Record<string, object>,
): object {
  const input = (name: Exclude<keyof typeof schemas, "stream">) => {
    const schema = schemas[name];
    return schema && (convert(schema, "input") as Json);
  };
  /** 參數要逐一列出，所以 schema 必須是欄位固定的物件。 */
  const fields = (name: "query" | "pathParams" | "headers" | "cookies") => {
    const schema = input(name);
    if (schema === undefined) return { properties: {}, required: [] };
    const { properties, required = [] } = dereference(schema, components);
    if (!properties) throw new Error(`${name} 要是欄位固定的物件`);
    return { properties: properties as Record<string, Json>, required: required as string[] };
  };

  const pathFields = fields("pathParams").properties;
  const headers = fields("headers");
  for (const name of Object.keys(headers.properties)) {
    if (name !== name.toLowerCase()) throw new Error(`header 的名稱要用小寫：${name}`);
    const reason = describedElsewhere[name];
    if (reason) throw new Error(`headers 不能包含 ${name}，${reason}`);
  }
  const listed = (location: string, { properties, required }: ReturnType<typeof fields>) =>
    Object.entries(properties).map(([name, schema]) => ({
      name,
      in: location,
      required: required.includes(name),
      schema,
    }));
  const parameters = [
    ...[...path.matchAll(/\/:([^/]+)/g)].map(([, name = ""]) => ({
      name,
      in: "path",
      required: true,
      schema: pathFields[name] ?? { type: "string" },
    })),
    ...listed("query", fields("query")),
    ...listed("header", headers),
    ...listed("cookie", fields("cookies")),
  ];
  // 路由只會宣告其中一個。
  const form = input("form");
  const body = input("body") ?? form;
  const mediaTypes = schemas.stream ?? (form ? formTypes(form, components) : ["application/json"]);
  const content = body ?? (schemas.stream && { type: "string", format: "binary" });

  // 框架自己會回的錯誤。其他的（例如 guard 丟出的 403）由 default 代表。
  const errors: Record<string, Json[]> = {};
  const problemRef = { $ref: "#/components/schemas/Problem" };
  if (security.length > 0) errors[401] = [problemRef];
  if (content) for (const status of [400, 413, 415]) errors[status] = [problemRef];
  if (body || schemas.query || schemas.pathParams || schemas.headers || schemas.cookies) {
    components.ValidationProblem = validationProblem;
    errors[422] = [{ $ref: "#/components/schemas/ValidationProblem" }];
  }

  const responses: Json = {};
  const descriptions: Record<string, string> = {};
  for (const [key, declared] of Object.entries(options.responses ?? {})) {
    const status = Number(key);
    if (!Number.isInteger(status) || status < 200 || status > 599) {
      throw new Error(`回應的狀態碼要在 200 到 599 之間：${key}`);
    }
    if (typeof declared !== "string" && !("~standard" in declared)) {
      const entries = Object.entries(declared.schemas);
      responses[key] = {
        description: `事件串流：${entries.map(([name]) => name).join("、")}`,
        content: {
          "text/event-stream": {
            // OpenAPI 3.1 只能描述整個內容，每種事件的格式放在擴充欄位。
            schema: { type: "string" },
            "x-events": Object.fromEntries(
              entries.map(([name, schema]) => [name, convert(schema, "output")]),
            ),
          },
        },
      };
      continue;
    }
    const text = typeof declared === "string" ? declared : undefined;
    const schema = typeof declared === "string" ? undefined : (convert(declared, "output") as Json);
    const description = text ?? (schema && dereference(schema, components).description);
    if (typeof description === "string") descriptions[key] = description;

    if (status >= 400) {
      const format = schema ? extend(schema, components) : problemRef;
      const others = errors[key] ?? [];
      // 只有說明時格式就是 Problem，框架的錯誤已經更明確就不必重複。
      errors[key] = schema || others.length === 0 ? [...others, format] : others;
      continue;
    }
    if (schema && (status === 204 || status === 205 || status >= 300)) {
      throw new Error(`${status} 沒有 body，只能寫說明`);
    }
    responses[key] = {
      description: descriptions[key] ?? successes[status] ?? "Success",
      ...(schema && { content: { "application/json": { schema } } }),
    };
  }
  for (const [status, formats] of [...Object.entries(errors), ["default", [problemRef]] as const]) {
    responses[status] = {
      description: descriptions[status] ?? titles[Number(status)] ?? "Error",
      content: {
        "application/problem+json": {
          schema: formats.length === 1 ? formats[0] : { anyOf: formats },
        },
      },
    };
  }

  return {
    ...(security.length > 0 && { security: requirements(security) }),
    ...(parameters.length > 0 && { parameters }),
    ...(content && {
      requestBody: {
        required: true,
        content: Object.fromEntries(mediaTypes.map((type) => [type, { schema: content }])),
      },
    }),
    responses,
  };
}

/** 只有 multipart 能傳檔案。有檔案欄位的表單不列出 urlencoded，以免文件網頁讓人選到不能用的格式。 */
function formTypes(schema: Json, components: Record<string, object>): string[] {
  const seen = new Set<unknown>();
  const hasFile = (value: unknown): boolean => {
    if (typeof value !== "object" || value === null || seen.has(value)) return false;
    seen.add(value);
    const target = dereference(value as Json, components);
    return target.format === "binary" || [target, ...Object.values(value)].some(hasFile);
  };
  return hasFile(schema)
    ? ["multipart/form-data"]
    : ["multipart/form-data", "application/x-www-form-urlencoded"];
}

/**
 * 在 Problem 加上 HttpError 的 extensions。
 * 直接合併欄位而不用 allOf：有些工具會輸出 additionalProperties: false，用 allOf 就沒有資料能通過。
 */
function extend(given: Json, components: Record<string, object>): Json {
  const schema = dereference(given, components);
  for (const keyword of ["anyOf", "oneOf"]) {
    const variants = schema[keyword];
    if (Array.isArray(variants))
      return { ...schema, [keyword]: variants.map((item) => extend(item, components)) };
  }
  if (schema.type !== "object") throw new Error("4xx 與 5xx 的 schema 要是物件，或物件的 union");
  return {
    ...schema,
    properties: { ...problem.properties, ...(schema.properties as Json | undefined) },
    required: [...new Set([...problem.required, ...((schema.required as string[]) ?? [])])],
  };
}

function dereference(schema: Json, components: Record<string, object>): Json {
  const name = String(schema.$ref ?? "").match(/^#\/components\/schemas\/(.+)$/)?.[1];
  return name === undefined ? schema : (components[name] as Json);
}

/**
 * 收集 components.schemas。JSON Schema 裡的 "#/$defs/…" 是相對於它自己的根，
 * 放進文件後會指錯地方，所以搬到 components 並改寫。
 */
function createComponents() {
  const schemas: Record<string, object> = {};
  // 以原本的內容辨認同一份定義，各路由才能共用。
  const placed = new Map<string, string>();

  function place(name: string, content: string, build: () => Json): string {
    const key = `${name}\n${content}`;
    const existing = placed.get(key);
    if (existing !== undefined) return existing;
    const base = name.replace(/[^\w.-]/g, "_");
    let unique = base;
    for (let i = 2; Object.hasOwn(schemas, unique) || reservedNames.includes(unique); i++) {
      unique = `${base}_${i}`;
    }
    placed.set(key, unique);
    // 先佔住名稱再展開，遞迴的定義才會結束。
    schemas[unique] = {};
    schemas[unique] = build();
    return unique;
  }

  function embed({ $schema: _, $defs = {}, ...root }: Json): Json {
    const definitions = $defs as Record<string, Json>;
    const context = JSON.stringify([root, definitions]);

    const rewrite = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(rewrite);
      if (typeof value !== "object" || value === null) return value;
      const result = Object.fromEntries(
        Object.entries(value).map(([key, item]) => [key, rewrite(item)]),
      );
      if (typeof result.$ref === "string") result.$ref = locate(result.$ref);
      return result;
    };
    const locate = (ref: string): string => {
      if (ref === "#") return `#/components/schemas/${place("Schema", context, rewriteRoot)}`;
      const name = ref.match(/^#\/\$defs\/([^/]+)$/)?.[1];
      const key = name && decodeURIComponent(name).replaceAll("~1", "/").replaceAll("~0", "~");
      const definition = key === undefined ? undefined : definitions[key];
      if (key === undefined || !definition) throw new Error(`不支援的 $ref：${ref}`);
      const content = JSON.stringify(reachable(definition));
      return `#/components/schemas/${place(key, content, () => rewrite(definition) as Json)}`;
    };
    const rewriteRoot = () => rewrite(root) as Json;
    /** 一份定義和它引用到的所有定義。內容相同才算同一份。 */
    const reachable = (start: Json) => {
      const found = new Map<string, unknown>([["", start]]);
      const visit = (value: unknown): void => {
        if (typeof value !== "object" || value === null) return;
        for (const item of Object.values(value)) visit(item);
        const ref = (value as Json).$ref;
        if (typeof ref !== "string" || found.has(ref)) return;
        const name = ref.replace(/^#\/\$defs\//, "");
        found.set(ref, ref === "#" ? root : definitions[name]);
        visit(found.get(ref));
      };
      visit(start);
      return [...found];
    };
    return rewriteRoot();
  }
  return { schemas, embed };
}

/** 框架自己的 schema，使用者的定義同名時改用別的名稱。 */
const reservedNames = ["Problem", "ValidationProblem"];
