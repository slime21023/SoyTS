// Which guards protect a path, and the proof that after a clean audit no route answers under a
// guarded prefix without the guards of that prefix.
include "Router.dfy"

module Zones {
  import opened Router

  // ---------------------------------------------------------------- which guards protect a path

  // Can one path match both patterns?
  predicate Overlap(a: Route, b: Route)
    decreases |a.segs|
  {
    if a.segs == [] && b.segs == [] then a.wild == b.wild
    else if a.segs == [] then a.wild
    else if b.segs == [] then b.wild
    else
      && (match (a.segs[0], b.segs[0])
          case (Static(x), Static(y)) => x == y
          case (Static(x), Param) => x != ""
          case (Param, Static(y)) => y != ""
          case (Param, Param) => true)
      && Overlap(Tail(a), Tail(b))
  }

  lemma OverlapSound(a: Route, b: Route, p: seq<string>)
    requires Match(a, p).Some? && Match(b, p).Some?
    ensures Overlap(a, b)
    decreases |p|
  {
    if a.segs != [] && b.segs != [] { OverlapSound(Tail(a), Tail(b), p[1..]); }
  }

  // Paths that show the answer "yes" is never a false alarm about the two patterns.
  function Common(a: Route, b: Route): seq<string>
    decreases |a.segs| + |b.segs|
  {
    if a.segs == [] && b.segs == [] then (if a.wild then ["x"] else [])
    else if a.segs == [] then Witness(b, "x")
    else if b.segs == [] then Witness(a, "x")
    else [if a.segs[0].Static? then a.segs[0].s else if b.segs[0].Static? then b.segs[0].s else "x"]
         + Common(Tail(a), Tail(b))
  }

  lemma OverlapExact(a: Route, b: Route)
    requires Overlap(a, b)
    ensures Match(a, Common(a, b)).Some? && Match(b, Common(a, b)).Some?
    decreases |a.segs| + |b.segs|
  {
    if a.segs != [] && b.segs != [] {
      OverlapExact(Tail(a), Tail(b));
      assert Common(a, b)[1..] == Common(Tail(a), Tail(b));
    } else if a.segs != [] {
      WitnessMatches(a, "x");
    } else if b.segs != [] {
      WitnessMatches(b, "x");
    }
  }

  // A scope claims its prefix and everything below it.
  datatype Zone = Zone(prefix: seq<Seg>, guards: set<nat>)

  predicate Under(z: Zone, p: seq<string>) {
    Match(Route(z.prefix, false), p).Some? || Match(Route(z.prefix, true), p).Some?
  }

  predicate Reaches(r: Route, z: Zone) {
    Overlap(r, Route(z.prefix, false)) || Overlap(r, Route(z.prefix, true))
  }

  // guards[id] holds the guards in front of the route with that id.
  predicate Audit(es: seq<Entry>, guards: seq<set<nat>>, zones: seq<Zone>)
    requires forall e :: e in es ==> e.id < |guards|
  {
    forall i, j :: 0 <= i < |es| && 0 <= j < |zones| && Reaches(es[i].route, zones[j]) ==>
      zones[j].guards <= guards[es[i].id]
  }

  // T9. After a clean audit, whatever route answers a path under a zone has all its guards,
  // including routes that were written somewhere else.
  lemma NoBypass(es: seq<Entry>, guards: seq<set<nat>>, zones: seq<Zone>, z: Zone, p: seq<string>)
    requires forall e :: e in es ==> e.id < |guards|
    requires Build(es).Ok? && Audit(es, guards, zones) && z in zones && Under(z, p)
    ensures var f := Lookup(Build(es).root, p); f.Some? ==> f.value.id < |guards| && z.guards <= guards[f.value.id]
  {
    TrieEqualsSpec(es, p);
    BuildGet(es);
    SpecIsBest(es, p);
    if Spec(es, p).Some? {
      var f := Spec(es, p).value;
      var i :| 0 <= i < |es| && es[i] == Entry(f.route, f.id);
      var j :| 0 <= j < |zones| && zones[j] == z;
      if Match(Route(z.prefix, false), p).Some? { OverlapSound(f.route, Route(z.prefix, false), p); }
      else { OverlapSound(f.route, Route(z.prefix, true), p); }
      assert Reaches(es[i].route, zones[j]);
    }
  }

  // Why middleware chosen by a path pattern is not enough: "/admin/*" misses "/admin".
  lemma PatternGuardGap()
    ensures var guard, route := Route([Static("admin")], true), Route([Static("admin")], false);
      Match(route, ["admin"]).Some? && Match(guard, ["admin"]).None?
  {}
}
