import { HttpError, ValidationError, type ValidationIssue } from "../request/errors.ts";
import type { InferOutput, SchemaIssue, StandardSchemaV1 } from "./standard-schema.ts";

/** Validates a value. Throws a ValidationError if it doesn't match the schema. */
export async function validate<S extends StandardSchemaV1>(
  schema: S,
  value: unknown,
): Promise<InferOutput<S>> {
  const result = await schema["~standard"].validate(value);
  if (result.issues === undefined) return result.value as InferOutput<S>;
  throw new ValidationError(result.issues.map(describe));
}

/** Implements `.body`. */
export function body<S extends StandardSchemaV1>(schema: S) {
  return async function body(c: { request: Request }): Promise<{ body: InferOutput<S> }> {
    return { body: await validate(schema, await readJson(c.request)) };
  };
}

/** Implements `.form`. */
export function form<S extends StandardSchemaV1>(schema: S) {
  return async function form(c: { request: Request }): Promise<{ form: InferOutput<S> }> {
    return { form: await validate(schema, toFields(await readForm(c.request))) };
  };
}

const mediaRange = /^(\*\/\*|[\w.+-]+\/(\*|[\w.+-]+))$/;

/** Implements `.stream`. */
export function stream(types: readonly string[]) {
  if (types.length === 0) throw new TypeError("stream needs at least one Content-Type");
  for (const type of types) {
    if (!mediaRange.test(type)) throw new TypeError(`Invalid Content-Type for stream: ${type}`);
  }
  const accepted = types.map((type) => type.toLowerCase());
  return function stream(c: { request: Request }): { stream: ReadableStream<Uint8Array> } {
    const given = mediaTypeOf(c.request);
    const matches = (type: string) =>
      type === "*/*" ||
      type === given ||
      (type.endsWith("/*") && given.startsWith(type.slice(0, -1)));
    if (!accepted.some(matches)) {
      throw new HttpError(415, { detail: `Content-Type must be ${types.join(" or ")}` });
    }
    return { stream: c.request.body ?? new Blob([]).stream() };
  };
}

/** Implements `.query`. */
export function query<S extends StandardSchemaV1>(schema: S) {
  return async function query(c: { request: Request }): Promise<{ query: InferOutput<S> }> {
    const { searchParams } = new URL(c.request.url);
    return { query: await validate(schema, toFields(searchParams)) };
  };
}

/** Implements `.pathParams`. */
export function pathParams<S extends StandardSchemaV1>(schema: S) {
  return async function pathParams(c: { params: object }): Promise<{ pathParams: InferOutput<S> }> {
    return { pathParams: await validate(schema, c.params) };
  };
}

/** Implements `.headers`. */
export function headers<S extends StandardSchemaV1>(schema: S) {
  return async function headers(c: { request: Request }): Promise<{ headers: InferOutput<S> }> {
    return { headers: await validate(schema, Object.fromEntries(c.request.headers)) };
  };
}

/** Implements `.cookies`. */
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

/**
 * A name that appears once has a single value, and a repeated one has an array. It takes one pass,
 * so many fields don't make it slow.
 */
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

/** Browsers put the cookie with the most specific path first, so the first one counts. */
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

/** No specification says how cookies are encoded. A value that isn't URL-encoded stays as it is. */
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
  // Any text can be parsed, so this can't fail.
  if (mediaType === urlencoded) return [...new URLSearchParams(await request.text())];
  if (mediaType !== multipart) {
    throw new HttpError(415, { detail: `Content-Type must be ${multipart} or ${urlencoded}` });
  }
  let data: FormData;
  try {
    data = await request.formData();
  } catch (cause) {
    // limitStream throws an HttpError for a body that's too large or incomplete. Anything else is a
    // malformed form.
    if (cause instanceof HttpError) throw cause;
    throw new HttpError(400, { detail: "Malformed multipart/form-data", cause });
  }
  // For an empty file field, browsers send an empty file without a name. Treat it as missing.
  return [...data].filter(([, value]) => typeof value === "string" || value.name || value.size > 0);
}

async function readJson(request: Request): Promise<unknown> {
  if (!/^application\/([\w.-]+\+)?json$/.test(mediaTypeOf(request))) {
    throw new HttpError(415, { detail: "Content-Type must be JSON" });
  }
  const text = await request.text();
  try {
    return JSON.parse(text);
  } catch (cause) {
    throw new HttpError(400, { detail: "Malformed JSON", cause });
  }
}
