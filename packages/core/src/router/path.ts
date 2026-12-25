// Characters that appear as themselves in a path segment: `Literal` in spec/Path.dfy.
const LITERAL = "A-Za-z0-9\\-._~!$&'()+,;=:@|[\\]^*";
const literalOnly = new RegExp(`^[${LITERAL}]*$`);
const isLiteral = new RegExp(`^[${LITERAL}]$`);

/** Nothing to rewrite or refuse: literal characters, no empty or dot segment. Covers most requests. */
const plain = new RegExp(`^(?:/(?!\\.{1,2}(?:/|$))[${LITERAL}]+)*/?$`);

/** `CanonSeg` in spec/Path.dfy: the one spelling of a segment, or undefined if it has none. */
export function canonicalSegment(raw: string): string | undefined {
  let text: string;
  if (literalOnly.test(raw)) {
    text = raw;
  } else {
    let decoded: string;
    try {
      decoded = decodeURIComponent(raw);
    } catch {
      return;
    }
    // Everything but literals must arrive encoded, and control characters not at all.
    // biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point
    if (!literalOnly.test(raw.replace(/%[0-9A-Fa-f]{2}/g, "")) || /[\0-\x1f\x7f]/.test(decoded))
      return;
    text = "";
    for (const char of decoded) text += isLiteral.test(char) ? char : encodeURIComponent(char);
  }
  return text === "." || text === ".." ? undefined : text;
}

/**
 * `Canon` in spec/Path.dfy. Undefined means the path must be refused, because the server and
 * a proxy in front of it could read it differently.
 */
export function canonicalPath(raw: string): string | undefined {
  if (raw[0] !== "/") return;
  if (plain.test(raw)) return raw;
  const segments = raw.slice(1).split("/");
  for (let i = 0; i < segments.length; i++) {
    if (segments[i] === "" && i < segments.length - 1) return;
    const segment = canonicalSegment(segments[i] as string);
    if (segment === undefined) return;
    segments[i] = segment;
  }
  return `/${segments.join("/")}`;
}

/** The path of a request target or URL as it was sent, without the query. */
export function pathOf(target: string): string {
  const query = target.indexOf("?");
  const url = query < 0 ? target : target.slice(0, query);
  if (url[0] === "/") return url;
  const scheme = url.indexOf("://");
  if (scheme < 0) return url;
  const start = url.indexOf("/", scheme + 3);
  return start < 0 ? "/" : url.slice(start);
}
