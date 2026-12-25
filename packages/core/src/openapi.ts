import type { RouteInfo } from "./app/assemble.ts";
import type { AssembledApp } from "./app/create-app.ts";
import type { SecurityScheme, SecuritySchemes } from "./app/security.ts";
import { titles } from "./request/errors.ts";
import type { StandardSchemaV1 } from "./steps/standard-schema.ts";

type Json = Record<string, unknown>;

/**
 * Converts a schema. Requests use the format before validation (input), and responses the format
 * after it (output).
 */
export type ConvertSchema = (schema: StandardSchemaV1, direction: "input" | "output") => object;

export interface OpenApiOptions {
  info: { title: string; version: string; description?: string };
  /**
   * Converts a schema to JSON Schema 2020-12. Defaults to Standard JSON Schema, so it's needed only
   * if your validation library doesn't support that.
   */
  convert?: ConvertSchema;
}

/** A plain object. To add something such as `servers`, spread it into a new one. */
export interface OpenApiDocument {
  openapi: string;
  info: OpenApiOptions["info"];
  paths: Record<string, Record<string, object>>;
  components: {
    schemas: Record<string, object>;
    securitySchemes?: Record<string, SecurityScheme>;
  };
}

/** Methods that OpenAPI 3.1 can express. */
const methods = ["GET", "PUT", "POST", "DELETE", "OPTIONS", "HEAD", "PATCH", "TRACE"];

/** Headers that are described in another way. OpenAPI ignores the first three as parameters. */
const describedElsewhere: Record<string, string> = {
  accept: "Declare response formats in responses",
  authorization: "Describe sign-in on the guard with describeSecurity",
  "content-type": "Declare the request format with .body, .form, or .stream",
  cookie: "Declare cookies with .cookies",
};

const successes: Record<number, string> = {
  200: "OK",
  201: "Created",
  202: "Accepted",
  204: "No Content",
};

/** The output of toProblemResponse. */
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
 * Generates an OpenAPI 3.1 document from an assembled app. Run it during development and builds,
 * not in the executable.
 *
 * It throws if it can't express a route or schema, instead of leaving it out.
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
      // OpenAPI treats paths that differ only in parameter names as the same.
      const shape = path.replace(/\{[^}]+\}/g, "{}");
      const known = shapes.get(shape) ?? path;
      if (known !== path) throw new Error(`the parameter names must match ${known}`);
      shapes.set(shape, path);

      collectSchemes(route.security, securitySchemes);
      const convertHere: ConvertSchema = (schema, direction) =>
        components.embed(convert(schema, direction) as Json);
      paths[path] ??= {};
      paths[path][route.method.toLowerCase()] = operation(route, convertHere, components.schemas);
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : String(cause);
      throw new Error(`${label} can't be expressed in OpenAPI: ${reason}`, { cause });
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
      throw new Error(`the security scheme ${name} has two different definitions`);
    }
    collected[name] = scheme;
  }
}

/**
 * Every combination of one scheme per guard. Any item of the array is enough, but everything within
 * an item is required.
 */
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
  if (!jsonSchema)
    throw new Error(`${vendor} can't convert to JSON Schema by itself. Provide convert`);
  return jsonSchema[direction]({ target: "draft-2020-12" });
}

function pathTemplate({ method, path }: RouteInfo): string {
  if (!methods.includes(method)) throw new Error("OpenAPI 3.1 doesn't support this method");
  if (path.includes("/*"))
    throw new Error("OpenAPI doesn't support * parameters. To leave the route out, set hidden");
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
  /** Parameters are listed one by one, so the schema has to be an object with fixed fields. */
  const fields = (name: "query" | "pathParams" | "headers" | "cookies") => {
    const schema = input(name);
    if (schema === undefined) return { properties: {}, required: [] };
    const { properties, required = [] } = dereference(schema, components);
    if (!properties) throw new Error(`${name} must be an object with fixed fields`);
    return { properties: properties as Record<string, Json>, required: required as string[] };
  };

  const pathFields = fields("pathParams").properties;
  const headers = fields("headers");
  for (const name of Object.keys(headers.properties)) {
    if (name !== name.toLowerCase()) throw new Error(`header names must be lowercase: ${name}`);
    const reason = describedElsewhere[name];
    if (reason) throw new Error(`headers can't contain ${name}. ${reason}`);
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
  // A route declares only one of these.
  const form = input("form");
  const body = input("body") ?? form;
  const mediaTypes = schemas.stream ?? (form ? formTypes(form, components) : ["application/json"]);
  const content = body ?? (schemas.stream && { type: "string", format: "binary" });

  // Errors that the framework itself returns. `default` stands for all others, such as a 403 from a
  // guard.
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
      throw new Error(`response status codes must be from 200 to 599: ${key}`);
    }
    if (typeof declared !== "string" && !("~standard" in declared)) {
      const entries = Object.entries(declared.schemas);
      responses[key] = {
        description: `Event stream: ${entries.map(([name]) => name).join(", ")}`,
        content: {
          "text/event-stream": {
            // OpenAPI 3.1 can only describe the whole content, so the format of each event goes in
            // an extension.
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
      // A description alone means the format is Problem. Skip it if the framework's own error is
      // more specific.
      errors[key] = schema || others.length === 0 ? [...others, format] : others;
      continue;
    }
    if (schema && (status === 204 || status === 205 || status >= 300)) {
      throw new Error(`${status} has no body, so it can have only a description`);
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

/**
 * Only multipart can carry files. A form with a file field doesn't list urlencoded, so that nobody
 * picks a format that can't work in the documentation page.
 */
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
 * Adds the `extensions` of an HttpError to Problem. This merges the fields instead of using allOf,
 * because some libraries emit additionalProperties: false, and then nothing could satisfy allOf.
 */
function extend(given: Json, components: Record<string, object>): Json {
  const schema = dereference(given, components);
  for (const keyword of ["anyOf", "oneOf"]) {
    const variants = schema[keyword];
    if (Array.isArray(variants))
      return { ...schema, [keyword]: variants.map((item) => extend(item, components)) };
  }
  if (schema.type !== "object")
    throw new Error("the schema of a 4xx or 5xx must be an object or a union of objects");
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
 * Collects components.schemas. In a JSON Schema, "#/$defs/…" is relative to its own root and would
 * point to the wrong place in the document. Definitions are moved to components, and the references
 * are rewritten.
 */
function createComponents() {
  const schemas: Record<string, object> = {};
  // Identifies a definition by its original content, so that routes can share it.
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
    // Reserve the name before expanding, so that recursive definitions end.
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
      if (key === undefined || !definition) throw new Error(`unsupported $ref: ${ref}`);
      const content = JSON.stringify(reachable(definition));
      return `#/components/schemas/${place(key, content, () => rewrite(definition) as Json)}`;
    };
    const rewriteRoot = () => rewrite(root) as Json;
    /**
     * A definition and everything it refers to. Two definitions are the same only if all of it is
     * equal.
     */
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

/** The framework's own schemas. A user's definition with the same name gets another name. */
const reservedNames = ["Problem", "ValidationProblem"];
