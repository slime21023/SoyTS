import { canonicalSegment } from "./path.ts";

/** One path segment: literal text, or `null` for a `:param`. */
export type Seg = string | null;

/** The same shape as `Route` in spec/Router.dfy, plus the capture names. */
export interface Pattern {
  segs: Seg[];
  /** Ends with a catch-all that takes one or more segments. */
  wild: boolean;
  names: string[];
}

const NAME = /^[A-Za-z_$][\w$]*$/;

/** `/users/:id`, `/files/*path`. Throws on anything the specification does not cover. */
export function parsePattern(source: string): Pattern {
  const fail = (why: string): never => {
    throw new SyntaxError(`Invalid route pattern "${source}": ${why}`);
  };
  if (source[0] !== "/") fail('it must start with "/"');

  const parts = source.slice(1).split("/");
  const segs: Seg[] = [];
  const names: string[] = [];
  let wild = false;

  const capture = (name: string) => {
    if (!NAME.test(name) || name === "__proto__") fail(`"${name}" is not a valid parameter name`);
    if (names.includes(name)) fail(`parameter "${name}" is used twice`);
    names.push(name);
  };

  parts.forEach((part, i) => {
    const last = i === parts.length - 1;
    if (part[0] === ":") {
      capture(part.slice(1));
      segs.push(null);
    } else if (part[0] === "*") {
      if (!last) fail("a catch-all must be the last segment");
      capture(part.slice(1));
      wild = true;
    } else {
      if (part === "" && !last) fail("empty segments are only allowed as a trailing slash");
      if (part.includes("*")) fail('"*" can only start a catch-all');
      const canonical = canonicalSegment(part);
      if (canonical === undefined) fail(`no request path can contain "${part}"`);
      if (canonical !== part) fail(`"${part}" must be written "${canonical}"`);
      segs.push(part);
    }
  });
  return { segs, wild, names };
}

type Names<P extends string> = P extends `${infer Head}/${infer Rest}`
  ? Name<Head> | Names<Rest>
  : Name<P>;
type Name<S extends string> = S extends `:${infer N}` ? N : S extends `*${infer N}` ? N : never;

/** `Params<'/users/:id'>` is `{ id: string }`. */
export type Params<P extends string> = { [K in Names<P>]: string };
