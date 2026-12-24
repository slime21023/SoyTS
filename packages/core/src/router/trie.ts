import { parsePattern } from "./pattern.ts";

export interface Leaf {
  id: number;
  path: string;
  names: string[];
}

/** Mirrors `Node` in spec/Router.dfy. */
export interface Node {
  leaf?: Leaf;
  wild?: Leaf;
  param?: Node;
  statics: Map<string, Node>;
}

export interface RouteDef {
  method: string;
  path: string;
}

export class RouteConflictError extends Error {
  constructor(method: string, a: string, b: string) {
    super(`Routes "${method} ${a}" and "${method} ${b}" match exactly the same paths`);
    this.name = "RouteConflictError";
  }
}

const empty = (): Node => ({ statics: new Map() });

/** One trie per method. Throws when two routes have the same shape. */
export function buildTries(routes: readonly RouteDef[]): Map<string, Node> {
  const roots = new Map<string, Node>();
  routes.forEach(({ method, path }, id) => {
    const { segs, wild, names } = parsePattern(path);
    let node = roots.get(method);
    if (!node) {
      node = empty();
      roots.set(method, node);
    }
    for (const seg of segs) {
      if (seg === null) {
        node.param ??= empty();
        node = node.param;
      } else {
        let child = node.statics.get(seg);
        if (!child) {
          child = empty();
          node.statics.set(seg, child);
        }
        node = child;
      }
    }
    const slot = wild ? "wild" : "leaf";
    const taken = node[slot];
    if (taken) throw new RouteConflictError(method, taken.path, path);
    node[slot] = { id, path, names };
  });
  return roots;
}
