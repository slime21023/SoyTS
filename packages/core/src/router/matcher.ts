import type { Leaf, Node } from "./trie.ts";

export interface Match<H> {
  handler: H;
  params: Record<string, string>;
}

export type Matcher<H> = (method: string, path: string) => Match<H> | undefined;

/** Decodes after matching, so an encoded slash never changes which route is chosen. */
export function decode(raw: string): string {
  if (raw.indexOf("%") < 0) return raw;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/** A trie node prepared for lookup. `key` is the literal text that leads to it. */
interface Plan {
  key: string;
  leaf: Leaf | undefined;
  wild: Leaf | undefined;
  param: Plan | undefined;
  edges: Choice | undefined;
}

/** Static edges, told apart by the one character that separates them best. */
interface Choice {
  offset: number;
  /** Indexed by character code. */
  next: (Choice | undefined)[];
  /** Tried first. Its key is a prefix of every edge in `next`. */
  edge: Plan | undefined;
}

function plan(key: string, node: Node): Plan {
  // Chains without a branch become one edge, so a key can contain slashes.
  while (key && !node.leaf && !node.wild && !node.param && node.statics.size === 1) {
    const [[next, child]] = node.statics as unknown as [[string, Node]];
    key += `/${next}`;
    node = child;
  }
  return {
    key,
    leaf: node.leaf,
    wild: node.wild,
    param: node.param && plan("", node.param),
    edges: choose([...node.statics].map(([k, child]) => plan(k, child))),
  };
}

function choose(edges: Plan[]): Choice | undefined {
  if (edges.length === 0) return;
  const shortest = edges.reduce((a, b) => (b.key.length < a.key.length ? b : a));
  let best = -1;
  let fewest = edges.length;
  for (let offset = 0; offset < shortest.key.length; offset++) {
    const largest = Math.max(...[...groupByChar(edges, offset).values()].map((g) => g.length));
    if (largest < fewest) [best, fewest] = [offset, largest];
  }
  if (best >= 0) return split(edges, best, undefined);
  // No character separates them, so the shortest key is a prefix of the others.
  return split(
    edges.filter((e) => e !== shortest),
    0,
    shortest,
  );
}

const groupByChar = (edges: Plan[], offset: number) =>
  Map.groupBy(edges, (e) => e.key.charCodeAt(offset));

function split(edges: Plan[], offset: number, edge: Plan | undefined): Choice {
  const next: Choice["next"] = [];
  for (const [char, group] of groupByChar(edges, offset)) next[char] = choose(group);
  return { offset, next, edge };
}

// Bounds of the captures: start and end of capture i are at 2i and 2i+1. A lookup is
// synchronous and never nested, so one buffer serves all of them.
const caps: number[] = [];

/** `Lookup` in spec/Router.dfy, over offsets into the path. */
function lookup(node: Plan, path: string, at: number, depth: number): Leaf | undefined {
  const length = path.length;
  if (at > length) return node.leaf;
  for (let c = node.edges; c !== undefined; c = c.next[path.charCodeAt(at + c.offset)]) {
    const e = c.edge;
    if (e !== undefined) {
      const end = at + e.key.length;
      if ((end === length || path.charCodeAt(end) === 47) && path.startsWith(e.key, at)) {
        const hit = lookup(e, path, end + 1, depth);
        if (hit !== undefined) return hit;
        break;
      }
    }
  }
  if (node.param !== undefined) {
    const slash = path.indexOf("/", at);
    const end = slash < 0 ? length : slash;
    if (end > at) {
      const hit = lookup(node.param, path, end + 1, depth + 1);
      if (hit !== undefined) {
        caps[2 * depth] = at;
        caps[2 * depth + 1] = end;
        return hit;
      }
    }
  }
  if (node.wild !== undefined) {
    caps[2 * depth] = at;
    caps[2 * depth + 1] = length;
    return node.wild;
  }
}

export function createMatcher<H>(roots: Map<string, Node>, handlers: readonly H[]): Matcher<H> {
  const plans: Record<string, Plan> = Object.create(null);
  for (const [method, root] of roots) plans[method] = plan("", root);
  return (method, path) => {
    const root = plans[method];
    if (root === undefined || path.charCodeAt(0) !== 47) return;
    const leaf = lookup(root, path, 1, 0);
    if (leaf === undefined) return;
    const params: Record<string, string> = {};
    const names = leaf.names;
    for (let i = 0; i < names.length; i++)
      params[names[i] as string] = decode(path.slice(caps[2 * i], caps[2 * i + 1]));
    return { handler: handlers[leaf.id] as H, params };
  };
}
