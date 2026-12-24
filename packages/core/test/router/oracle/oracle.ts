import { createRequire } from "node:module";
import type { Pattern, Seg } from "../../../src/router/pattern.ts";

const { _dafny, BigNumber, Router, Zones, Http, Path } = createRequire(import.meta.url)(
  "./generated.cjs",
);
const { Entry, Route, Seg: DafnySeg, __default: spec } = Router;
const str = (s: string) => _dafny.Seq.UnicodeFromString(s);

export interface Oracle {
  /** What `Build` says: do two routes have the same shape? */
  conflict: boolean;
  /** `Spec`, the linear scan. Captures are raw. */
  match(path: string): { id: number; caps: string[] } | undefined;
}

const segments = (segs: readonly Seg[]) =>
  _dafny.Seq.of(
    ...segs.map((s) => (s === null ? DafnySeg.create_Param() : DafnySeg.create_Static(str(s)))),
  );
const toEntries = (patterns: Pattern[]) =>
  _dafny.Seq.of(
    ...patterns.map(({ segs, wild }, id) =>
      Entry.create_Entry(Route.create_Route(segments(segs), wild), new BigNumber(id)),
    ),
  );

export function oracle(patterns: Pattern[]): Oracle {
  const entries = toEntries(patterns);
  return {
    conflict: spec.Build(entries).is_Conflict,
    match(path) {
      const found = spec.Spec(entries, spec.Split(str(path.slice(1))));
      if (found.is_None) return;
      const { dtor_id, dtor_caps } = found.dtor_value;
      return { id: dtor_id.toNumber(), caps: [...dtor_caps].map((c) => c.toVerbatimString(false)) };
    },
  };
}

const idSet = (ids: number[]) => _dafny.Set.fromElements(...ids.map((id) => new BigNumber(id)));

/** `Audit`: do all routes have the guards of every zone they reach? Guards are numbers here. */
export function auditOracle(
  routes: { pattern: Pattern; guards: number[] }[],
  zones: { prefix: readonly Seg[]; guards: number[] }[],
): boolean {
  return Zones.__default.Audit(
    toEntries(routes.map((r) => r.pattern)),
    _dafny.Seq.of(...routes.map((r) => idSet(r.guards))),
    _dafny.Seq.of(...zones.map((z) => Zones.Zone.create_Zone(segments(z.prefix), idSet(z.guards)))),
  );
}

/** `Dispatch`: the kind of answer, with the route id or the Allow list. */
export function dispatchOracle(table: Record<string, Pattern[]>, method: string, path: string) {
  let routes = _dafny.Map.Empty;
  for (const [m, patterns] of Object.entries(table))
    routes = routes.update(str(m), toEntries(patterns));
  const answer = Http.__default.Dispatch(routes, str(method), spec.Split(str(path.slice(1))));
  if (answer.is_Handle) return { kind: "handle", id: answer.dtor_found.dtor_id.toNumber() };
  if (answer.is_NotFound) return { kind: "notFound" };
  const allow: string[] = [...answer.dtor_allow].map((m) => m.toVerbatimString(false)).sort();
  return { kind: answer.is_Describe ? "describe" : "notAllowed", allow };
}

/** `AuditScopes`. */
export function auditScopesOracle(scopes: { pattern: Pattern; guards: number[] }[]): boolean {
  return Http.__default.AuditScopes(
    toEntries(scopes.map((s) => s.pattern)),
    _dafny.Seq.of(...scopes.map((s) => idSet(s.guards))),
  );
}

/** `Canon`, except that the specification does not check for UTF-8. */
export function canonOracle(path: string): string | undefined {
  const result = Path.__default.Canon(spec.Split(str(path.slice(1))));
  return result.is_None ? undefined : `/${spec.Join(result.dtor_value).toVerbatimString(false)}`;
}
