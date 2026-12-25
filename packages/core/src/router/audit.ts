// Both zones and scopes come from `group`. The names match the specification. A zone is a prefix
// with guards, used to audit routes. A scope has the steps that run when no route matches (404 and
// 405).
import type { Pattern, Seg } from "./pattern.ts";

/** The audit only checks whether guards are the same function. It never calls them. */
type Guard = (c: never) => unknown;

export interface Guarded {
  /** For messages, such as `GET /admin/users`. */
  label: string;
  guards: readonly Guard[];
}

export interface AuditedRoute extends Guarded {
  pattern: Pattern;
  /** Zones this route is meant to answer under without their guards. */
  bypasses: readonly string[];
}

/** The prefix of a group with guards, and everything below it. */
export interface Zone extends Guarded {
  prefix: readonly Seg[];
}

type Shape = { segs: readonly Seg[]; wild: boolean };

/** `Overlap` in spec/Zones.dfy: can one path match both patterns? */
export function overlap(a: Shape, b: Shape): boolean {
  for (let i = 0; ; i++) {
    const endA = i === a.segs.length;
    const endB = i === b.segs.length;
    if (endA && endB) return a.wild === b.wild;
    if (endA) return a.wild;
    if (endB) return b.wild;
    const x = a.segs[i];
    const y = b.segs[i];
    const compatible = x === null ? y !== "" : y === null ? x !== "" : x === y;
    if (!compatible) return false;
  }
}

export class GuardBypassError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GuardBypassError";
  }
}

/** `Better` in spec/Router.dfy: does `a` win on paths that both match? */
function better(a: Shape, b: Shape): boolean {
  const i = a.segs.findIndex((seg, i) => i >= b.segs.length || seg !== b.segs[i]);
  if (i < 0) return false;
  return i === b.segs.length ? b.wild : a.segs[i] !== null && b.segs[i] === null;
}

const missingFrom = (route: Guarded, zone: Guarded) =>
  zone.guards.filter((g) => !route.guards.includes(g));
const nameAll = (guards: readonly Guard[]) =>
  guards.map((g) => g.name || "an unnamed guard").join(", ");

/** `Audit` in spec/Zones.dfy. Throws unless every route has the guards of every zone it reaches. */
export function audit(routes: readonly AuditedRoute[], zones: readonly Zone[]): void {
  for (const route of routes) {
    const unused = new Set(route.bypasses);
    for (const zone of zones) {
      const reaches =
        overlap(route.pattern, { segs: zone.prefix, wild: false }) ||
        overlap(route.pattern, { segs: zone.prefix, wild: true });
      const missing = missingFrom(route, zone);
      if (
        !reaches ||
        missing.length === 0 ||
        unused.delete(zone.label) ||
        route.bypasses.includes(zone.label)
      )
        continue;
      const twin = route.guards.find((g) => missing.some((m) => m.name === g.name));
      const hint = twin
        ? `It has another function called ${twin.name}; create the guard once and share it. `
        : "";
      throw new GuardBypassError(
        `"${route.label}" can answer paths under "${zone.label}" without ${nameAll(missing)}. ${hint}` +
          `Move it into that group, or add { bypasses: ['${zone.label}'] } if this is intended.`,
      );
    }
    if (unused.size)
      throw new GuardBypassError(
        `"${route.label}" lists bypasses it does not need: ${[...unused].join(", ")}`,
      );
  }
}

/**
 * `AuditScopes` in spec/Http.dfy. Answers without a handler, such as 404, run the steps of one scope.
 * Throws unless that scope has the guards of all scopes over the same path.
 */
export function auditScopes(scopes: readonly (Guarded & { pattern: Pattern })[]): void {
  for (const a of scopes) {
    for (const b of scopes) {
      const missing = missingFrom(a, b);
      if (missing.length === 0 || !overlap(a.pattern, b.pattern) || better(b.pattern, a.pattern))
        continue;
      throw new GuardBypassError(
        `Groups "${a.label}" and "${b.label}" claim some of the same paths, but "${a.label}" lacks ` +
          `${nameAll(missing)}. Give both groups the same guards, or list the steps on the routes of one of them instead.`,
      );
    }
  }
}
