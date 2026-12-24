import type { Match, Matcher } from "./matcher.ts";

export type Answer<H> =
  | { kind: "handle"; match: Match<H> }
  | { kind: "describe" | "notAllowed"; allow: string[] }
  | { kind: "notFound" };

const METHOD = /^[A-Z][A-Z-]*$/;

/** Throws on a method that could never be requested, or that the server answers itself. */
export function checkMethod(method: string): void {
  if (!METHOD.test(method))
    throw new SyntaxError(`Invalid method "${method}": methods are upper case`);
  if (method === "HEAD")
    throw new SyntaxError(
      "HEAD is answered by the GET route; read c.request.method there if it matters",
    );
}

/** `Dispatch` in spec/Http.dfy. `methods` are the methods that have routes. */
export function dispatch<H>(
  match: Matcher<H>,
  methods: readonly string[],
  method: string,
  path: string,
): Answer<H> {
  const found = match(method === "HEAD" ? "GET" : method, path);
  if (found) return { kind: "handle", match: found };

  // An OPTIONS catch-all must not turn every 404 into a 405.
  const allow = methods.filter((m) => m !== "OPTIONS" && match(m, path));
  if (allow.length === 0) return { kind: "notFound" };
  if (allow.includes("GET")) allow.push("HEAD");
  allow.push("OPTIONS");
  return { kind: method === "OPTIONS" ? "describe" : "notAllowed", allow: allow.sort() };
}
