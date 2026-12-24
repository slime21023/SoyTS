// What a server answers for a method and a path, including when no handler fits.
include "Zones.dfy"

module Http {
  import opened Router
  import opened Zones

  type Method = string
  const GET: Method := "GET"
  const HEAD: Method := "HEAD"
  const OPTIONS: Method := "OPTIONS"

  // The routes of each method. HEAD has no routes of its own.
  type Table = t: map<Method, seq<Entry>> | HEAD !in t

  datatype Answer =
    | Handle(found: Found)
    | Describe(allow: set<Method>)    // 204 for OPTIONS
    | NotAllowed(allow: set<Method>)  // 405
    | NotFound                        // 404

  function Find(t: Table, m: Method, p: seq<string>): Option<Found> {
    if m in t then Spec(t[m], p) else None
  }

  // OPTIONS routes do not make a path exist: a catch-all for preflights must not turn 404 into 405.
  function Serving(t: Table, p: seq<string>): set<Method> {
    set m | m in t && m != OPTIONS && Find(t, m, p).Some?
  }

  function Allow(t: Table, p: seq<string>): set<Method> {
    Serving(t, p) + {OPTIONS} + if GET in Serving(t, p) then {HEAD} else {}
  }

  function Dispatch(t: Table, m: Method, p: seq<string>): Answer {
    var found := Find(t, if m == HEAD then GET else m, p);
    if found.Some? then Handle(found.value)
    else if Serving(t, p) == {} then NotFound
    else if m == OPTIONS then Describe(Allow(t, p))
    else NotAllowed(Allow(t, p))
  }

  // T10. HEAD is answered exactly as GET, so it also passes the same guards.
  lemma HeadIsGet(t: Table, p: seq<string>)
    ensures Dispatch(t, HEAD, p) == Dispatch(t, GET, p)
  {}

  // T11. The Allow header is exact: listed methods work, all others are refused with 405.
  lemma AllowExact(t: Table, m: Method, p: seq<string>)
    requires Serving(t, p) != {}
    ensures m in Allow(t, p) <==> Dispatch(t, m, p).Handle? || Dispatch(t, m, p).Describe?
    ensures m !in Allow(t, p) <==> Dispatch(t, m, p) == NotAllowed(Allow(t, p))
  {}

  // T12. Whether a path exists does not depend on the method that asks.
  lemma NotFoundForAll(t: Table, m: Method, n: Method, p: seq<string>)
    requires Dispatch(t, m, p).NotFound? && n != OPTIONS
    ensures Dispatch(t, n, p).NotFound?
  {
    var k := if n == HEAD then GET else n;
    if Find(t, k, p).Some? { assert k in Serving(t, p); }
  }

  // Answers without a handler run the steps of a scope. `es` holds the prefixes of all scopes,
  // looked up like routes, so the most specific scope is chosen.
  predicate AuditScopes(es: seq<Entry>, guards: seq<set<nat>>)
    requires forall e :: e in es ==> e.id < |guards|
  {
    forall i, j :: 0 <= i < |es| && 0 <= j < |es| && Overlap(es[i].route, es[j].route) ==>
      Better(es[j].route, es[i].route) || guards[es[j].id] <= guards[es[i].id]
  }

  // T13. Also a 404, a 405 or an automatic OPTIONS passes the guards of every scope over the path.
  lemma FallbackGuarded(es: seq<Entry>, guards: seq<set<nat>>, e: Entry, p: seq<string>)
    requires forall x :: x in es ==> x.id < |guards|
    requires Build(es).Ok? && AuditScopes(es, guards) && e in es && Match(e.route, p).Some?
    ensures var f := Lookup(Build(es).root, p);
      f.Some? && f.value.id < |guards| && guards[e.id] <= guards[f.value.id]
  {
    TrieEqualsSpec(es, p);
    BuildGet(es);
    SpecIsBest(es, p);
    var f := Spec(es, p).value;
    var i :| 0 <= i < |es| && es[i] == Entry(f.route, f.id);
    var j :| 0 <= j < |es| && es[j] == e;
    OverlapSound(f.route, e.route, p);
    if e.route != f.route { Trichotomy(f.route, e.route, p); }
    else if i < j {} else if j < i {}
  }
}
