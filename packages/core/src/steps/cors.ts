import type { Base } from "../request/context.ts";
import { toProblemResponse } from "../request/errors.ts";
import type { AnyStep, Wrap } from "../request/pipeline.ts";
import { requestIdHeader } from "../request/request-id.ts";
import { editHeaders } from "../request/response-headers.ts";

export interface CorsOptions {
  /**
   * Origins that may read responses, such as `["https://app.example.com"]`. Write them in
   * lowercase, without a path or default port. `"*"` means any website.
   */
  origins: "*" | readonly string[];
  /**
   * Lets browsers send cookies. Can't be combined with `"*"`. Not needed for the Authorization
   * header. Defaults to false.
   */
  credentials?: boolean;
  /**
   * Allowed methods. By default, a preflight allows the method it asks for, and one that doesn't
   * exist gets a 405 later.
   */
  methods?: readonly string[];
  /** Allowed request headers. By default, a preflight allows the ones it asks for. */
  headers?: readonly string[];
  /** Response headers that the frontend can read. Defaults to `["x-request-id"]`. */
  exposeHeaders?: readonly string[];
  /** How long browsers can reuse the result of a preflight. Defaults to 600. */
  maxAgeSeconds?: number;
}

const corsSteps = new WeakSet<object>();

/**
 * Browsers send an Origin as protocol://host[:port]. It's compared as text, so any other spelling
 * would never match.
 */
export function assertOrigin(origin: string, owner = "cors"): void {
  let valid = /^[a-z][a-z\d+.-]*:\/\/[^/?#@*\s]+$/.test(origin);
  // Other protocols, such as capacitor:// for pages inside an app, have no standard spelling to
  // compare with.
  if (valid && /^https?:/.test(origin)) {
    valid = URL.canParse(origin) && new URL(origin).origin === origin;
  }
  if (!valid) {
    throw new TypeError(
      `Invalid ${owner} origin "${origin}". Write it like "https://app.example.com", in lowercase and without a path, default port, or wildcard`,
    );
  }
}

/**
 * Lets browser apps on other origins read this app's responses.
 *
 * Put it before every other step, usually first in `group("/", …)`. It answers preflight requests
 * itself, because they carry no credentials and a guard would reject them. Other requests go
 * through all steps, and errors have CORS headers too.
 *
 * CORS doesn't block requests, so don't rely on it to prevent CSRF.
 */
export function cors({
  origins,
  credentials = false,
  methods,
  headers: requestHeaders,
  exposeHeaders = [requestIdHeader],
  maxAgeSeconds = 600,
}: CorsOptions): Wrap<Base> {
  if (origins === "*") {
    if (credentials) throw new TypeError('cors cannot combine credentials with origins: "*"');
  } else {
    // A string without brackets would be split into characters.
    if (!Array.isArray(origins)) throw new TypeError('The origins of cors must be an array or "*"');
    for (const origin of origins) assertOrigin(origin);
  }
  if (!Number.isInteger(maxAgeSeconds) || maxAgeSeconds < 0) {
    throw new RangeError(`Invalid maxAgeSeconds of cors: ${maxAgeSeconds}`);
  }
  const allowed = new Set(origins === "*" ? [] : origins);

  /** Adds the allowed origin. Returns false if it isn't allowed. */
  function allow(headers: Headers, origin: string | null): boolean {
    if (origins === "*") {
      headers.set("access-control-allow-origin", "*");
      return true;
    }
    // Add this even if the origin isn't allowed. Otherwise, a cache could give one origin's
    // response to another.
    headers.append("vary", "Origin");
    if (origin === null || !allowed.has(origin)) return false;
    headers.set("access-control-allow-origin", origin);
    if (credentials) headers.set("access-control-allow-credentials", "true");
    return true;
  }

  function preflight(request: Request, method: string): Response {
    const headers = new Headers();
    if (allow(headers, request.headers.get("origin"))) {
      headers.set("access-control-allow-methods", methods?.join(", ") ?? method);
      const wanted =
        requestHeaders?.join(", ") ?? request.headers.get("access-control-request-headers");
      if (wanted) headers.set("access-control-allow-headers", wanted);
      headers.set("access-control-max-age", String(maxAgeSeconds));
    }
    return new Response(null, { status: 204, headers });
  }

  const step: Wrap<Base> = {
    async around({ request }, next) {
      const origin = request.headers.get("origin");
      const method = request.headers.get("access-control-request-method");
      if (request.method === "OPTIONS" && origin !== null && method !== null) {
        return preflight(request, method);
      }
      // createApp still logs the cause of a 5xx.
      const response = await next().catch(toProblemResponse);
      return editHeaders(response, (headers) => {
        // Keep what the handler set, such as for a file that every website may read.
        if (headers.has("access-control-allow-origin")) return;
        if (allow(headers, origin) && exposeHeaders.length > 0) {
          headers.set("access-control-expose-headers", exposeHeaders.join(", "));
        }
      });
    },
  };
  corsSteps.add(step);
  return step;
}

/** Routes have no OPTIONS of their own, so a cors on a route would never get the preflight. */
export function assertNoCors(label: string, steps: readonly AnyStep[]): void {
  if (steps.some((step) => corsSteps.has(step))) {
    throw new TypeError(
      `The cors of ${label} never gets preflight requests. Move it to the steps of a group`,
    );
  }
}

/**
 * A guard that runs first would reject the preflight, which carries no credentials. `steps`
 * includes those of outer groups.
 */
export function assertCorsFirst(label: string, steps: readonly AnyStep[]): void {
  const index = steps.findIndex((step) => corsSteps.has(step));
  if (index < 0) return;
  const guard = steps.slice(0, index).find((step) => typeof step === "function");
  if (guard) {
    const name = guard.name || "an unnamed guard";
    throw new TypeError(
      `The cors of group "${label}" must come before ${name}, or preflight requests are rejected`,
    );
  }
  if (steps.slice(index + 1).some((step) => corsSteps.has(step))) {
    throw new TypeError(
      `group "${label}" has two cors steps, and the outer one answers preflight requests first. Keep only one`,
    );
  }
}
