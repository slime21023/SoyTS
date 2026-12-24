// Semantics of the router, a trie that implements them, and the proof that both agree.
// The compiled JS of this file is the oracle for the differential tests.
module Router {
  datatype Option<+T> = None | Some(value: T)

  datatype Seg = Static(s: string) | Param
  // `wild` means the pattern ends with a catch-all that takes one or more segments.
  datatype Route = Route(segs: seq<Seg>, wild: bool)
  datatype Entry = Entry(route: Route, id: nat)
  datatype Found = Found(route: Route, id: nat, caps: seq<string>)

  function Tail(r: Route): Route
    requires r.segs != []
  { Route(r.segs[1..], r.wild) }

  // ---------------------------------------------------------------- paths

  function Split(s: string): (r: seq<string>)
    ensures |r| >= 1
  {
    if s == "" then [""]
    else if s[0] == '/' then [""] + Split(s[1..])
    else var r := Split(s[1..]); [[s[0]] + r[0]] + r[1..]
  }

  function Join(p: seq<string>): string {
    if |p| == 0 then "" else if |p| == 1 then p[0] else p[0] + "/" + Join(p[1..])
  }

  // Splitting loses nothing, so a catch-all capture is exactly the raw rest of the path.
  lemma JoinSplit(s: string)
    ensures Join(Split(s)) == s
  {
    if s != "" {
      JoinSplit(s[1..]);
      var r := Split(s[1..]);
      if s[0] == '/' {
        assert ([""] + r)[1..] == r;
      } else {
        var q := [[s[0]] + r[0]] + r[1..];
        assert q[1..] == r[1..];
        if |r| == 1 { assert Join(q) == [s[0]] + r[0]; }
        else { assert Join(q) == [s[0]] + (r[0] + "/" + Join(r[1..])); }
      }
    }
  }

  // ---------------------------------------------------------------- specification

  function Match(r: Route, p: seq<string>): Option<seq<string>>
    decreases |p|
  {
    if r.segs == [] then
      if r.wild then (if p == [] then None else Some([Join(p)]))
      else if p == [] then Some([]) else None
    else if p == [] then None
    else match r.segs[0]
      case Static(s) => if p[0] == s then Match(Tail(r), p[1..]) else None
      case Param =>
        if p[0] == "" then None
        else match Match(Tail(r), p[1..])
          case None => None
          case Some(c) => Some([p[0]] + c)
  }

  // Compared left to right: static, then param, then catch-all.
  predicate Better(a: Route, b: Route)
    decreases |a.segs|
  {
    if a.segs == [] then false
    else if b.segs == [] then b.wild
    else if a.segs[0] == b.segs[0] then Better(Tail(a), Tail(b))
    else a.segs[0].Static? && b.segs[0].Param?
  }

  // The definition of "the right answer". No order of registration in it.
  ghost predicate IsBest(es: seq<Entry>, p: seq<string>, f: Found) {
    && Entry(f.route, f.id) in es
    && Match(f.route, p) == Some(f.caps)
    && forall e :: e in es && Match(e.route, p).Some? ==> e.route == f.route || Better(f.route, e.route)
  }

  // Executable form of the specification: a linear scan.
  function Spec(es: seq<Entry>, p: seq<string>): Option<Found> {
    if es == [] then None
    else
      var rest := Spec(es[1..], p);
      match Match(es[0].route, p)
      case None => rest
      case Some(c) =>
        if rest.None? || Better(es[0].route, rest.value.route)
        then Some(Found(es[0].route, es[0].id, c)) else rest
  }

  ghost predicate Distinct(es: seq<Entry>) {
    forall i, j :: 0 <= i < j < |es| ==> es[i].route != es[j].route
  }

  lemma Eta(a: Route, b: Route)
    requires a.segs != [] && b.segs != [] && a.segs[0] == b.segs[0] && Tail(a) == Tail(b)
    ensures a == b
  {
    assert a.segs == [a.segs[0]] + a.segs[1..];
    assert b.segs == [b.segs[0]] + b.segs[1..];
  }

  // Two different routes that match the same path are always ordered, one way only.
  lemma Trichotomy(a: Route, b: Route, p: seq<string>)
    requires Match(a, p).Some? && Match(b, p).Some? && a != b
    ensures Better(a, b) != Better(b, a)
    decreases |p|
  {
    if a.segs != [] && b.segs != [] && a.segs[0] == b.segs[0] {
      if Tail(a) == Tail(b) { Eta(a, b); }
      Trichotomy(Tail(a), Tail(b), p[1..]);
    }
  }

  lemma Transitive(a: Route, b: Route, c: Route)
    requires Better(a, b) && Better(b, c)
    ensures Better(a, c)
    decreases |a.segs|
  {
    if c.segs != [] && a.segs[0] == b.segs[0] && b.segs[0] == c.segs[0] {
      Transitive(Tail(a), Tail(b), Tail(c));
    }
  }

  lemma BestUnique(es: seq<Entry>, p: seq<string>, f: Found, g: Found)
    requires Distinct(es) && IsBest(es, p, f) && IsBest(es, p, g)
    ensures f == g
  {
    if f.route != g.route { Trichotomy(f.route, g.route, p); }
    var i :| 0 <= i < |es| && es[i] == Entry(f.route, f.id);
    var j :| 0 <= j < |es| && es[j] == Entry(g.route, g.id);
    if i < j {} else if j < i {}
  }

  lemma SpecIsBest(es: seq<Entry>, p: seq<string>)
    requires Distinct(es)
    ensures Spec(es, p).None? ==> forall e :: e in es ==> Match(e.route, p).None?
    ensures Spec(es, p).Some? ==> IsBest(es, p, Spec(es, p).value)
  {
    if es != [] {
      var t := es[1..];
      assert Distinct(t);
      SpecIsBest(t, p);
      assert forall e :: e in es <==> e == es[0] || e in t;
      var rest := Spec(t, p);
      if Match(es[0].route, p).Some? && rest.Some? {
        var a, b := es[0].route, rest.value.route;
        assert a != b by {
          var j :| 0 <= j < |t| && t[j] == Entry(b, rest.value.id);
          assert es[j + 1] == t[j];
        }
        Trichotomy(a, b, p);
        if Better(a, b) {
          forall e | e in es && Match(e.route, p).Some?
            ensures e.route == a || Better(a, e.route)
          {
            if e != es[0] && e.route != b { Transitive(a, b, e.route); }
          }
        }
      }
    }
  }

  // ---------------------------------------------------------------- trie

  datatype Node = Node(leaf: Option<nat>, wild: Option<nat>, param: Option<Node>, statics: map<string, Node>)

  const Empty := Node(None, None, None, map[])

  function Get(n: Node, r: Route): Option<nat>
    decreases |r.segs|
  {
    if r.segs == [] then (if r.wild then n.wild else n.leaf)
    else match r.segs[0]
      case Static(s) => if s in n.statics then Get(n.statics[s], Tail(r)) else None
      case Param => if n.param.Some? then Get(n.param.value, Tail(r)) else None
  }

  function Insert(n: Node, r: Route, id: nat): Node
    decreases |r.segs|
  {
    if r.segs == [] then (if r.wild then n.(wild := Some(id)) else n.(leaf := Some(id)))
    else match r.segs[0]
      case Static(s) =>
        var c := if s in n.statics then n.statics[s] else Empty;
        n.(statics := n.statics[s := Insert(c, Tail(r), id)])
      case Param =>
        var c := if n.param.Some? then n.param.value else Empty;
        n.(param := Some(Insert(c, Tail(r), id)))
  }

  function OrElse(a: Option<Found>, b: Option<Found>): Option<Found> { if a.Some? then a else b }

  function Push(s: Seg, cap: seq<string>, f: Option<Found>): Option<Found> {
    match f
    case None => None
    case Some(x) => Some(Found(Route([s] + x.route.segs, x.route.wild), x.id, cap + x.caps))
  }

  function Lookup(n: Node, p: seq<string>): Option<Found>
    decreases |p|
  {
    if p == [] then
      match n.leaf { case Some(id) => Some(Found(Route([], false), id, [])) case None => None }
    else
      var a := if p[0] in n.statics then Push(Static(p[0]), [], Lookup(n.statics[p[0]], p[1..])) else None;
      if a.Some? then a else
      var b := if p[0] != "" && n.param.Some? then Push(Param, [p[0]], Lookup(n.param.value, p[1..])) else None;
      if b.Some? then b else
      match n.wild { case Some(id) => Some(Found(Route([], true), id, [Join(p)])) case None => None }
  }

  datatype Built = Ok(root: Node) | Conflict(index: nat)

  // Routes are added from the last to the first; Conflict names a route whose shape is taken.
  function Build(es: seq<Entry>): Built {
    if es == [] then Ok(Empty)
    else match Build(es[1..])
      case Conflict(i) => Conflict(i + 1)
      case Ok(n) => if Get(n, es[0].route).Some? then Conflict(0) else Ok(Insert(n, es[0].route, es[0].id))
  }

  lemma GetEmpty(r: Route)
    ensures Get(Empty, r) == None
  {}

  lemma GetInsert(n: Node, r: Route, id: nat, q: Route)
    ensures Get(Insert(n, r, id), q) == if q == r then Some(id) else Get(n, q)
    decreases |r.segs|
  {
    if r.segs != [] && q.segs != [] && r.segs[0] == q.segs[0] {
      var c := match r.segs[0]
        case Static(s) => if s in n.statics then n.statics[s] else Empty
        case Param => if n.param.Some? then n.param.value else Empty;
      GetInsert(c, Tail(r), id, Tail(q));
      GetEmpty(Tail(q));
      if Tail(q) == Tail(r) { Eta(q, r); }
    }
  }

  lemma BuildGet(es: seq<Entry>)
    ensures Build(es).Ok? <==> Distinct(es)
    ensures Build(es).Ok? ==> forall r, id: nat :: Get(Build(es).root, r) == Some(id) <==> Entry(r, id) in es
  {
    if es == [] {
      forall r ensures Get(Empty, r) == None { GetEmpty(r); }
    } else {
      var t := es[1..];
      BuildGet(t);
      assert forall e :: e in es <==> e == es[0] || e in t;
      if Build(t).Ok? {
        var n := Build(t).root;
        var e0 := es[0];
        if Get(n, e0.route).Some? {
          assert Entry(e0.route, Get(n, e0.route).value) in t;
          var j :| 0 <= j < |t| && t[j] == Entry(e0.route, Get(n, e0.route).value);
          assert es[j + 1].route == es[0].route;
        } else {
          forall i, j | 0 <= i < j < |es| ensures es[i].route != es[j].route {
            assert es[j] == t[j - 1];
            if i == 0 {
              assert Entry(es[j].route, es[j].id) in t;
            } else { assert es[i] == t[i - 1]; }
          }
          forall r, id: nat ensures Get(Build(es).root, r) == Some(id) <==> Entry(r, id) in es {
            GetInsert(n, e0.route, e0.id, r);
          }
        }
      } else {
        assert !Distinct(es) by {
          var i, j :| 0 <= i < j < |t| && t[i].route == t[j].route;
          assert es[i + 1].route == es[j + 1].route;
        }
      }
    }
  }

  lemma LookupNone(n: Node, p: seq<string>, r: Route)
    requires Lookup(n, p).None? && Get(n, r).Some?
    ensures Match(r, p).None?
    decreases |p|
  {
    if p != [] && r.segs != [] {
      match r.segs[0]
      case Static(s) => if s == p[0] { LookupNone(n.statics[s], p[1..], Tail(r)); }
      case Param => if p[0] != "" { LookupNone(n.param.value, p[1..], Tail(r)); }
    }
  }

  lemma LookupSome(n: Node, p: seq<string>)
    requires Lookup(n, p).Some?
    ensures var f := Lookup(n, p).value;
      Get(n, f.route) == Some(f.id) && Match(f.route, p) == Some(f.caps)
    decreases |p|
  {
    if p != [] {
      var f := Lookup(n, p).value;
      if p[0] in n.statics && Lookup(n.statics[p[0]], p[1..]).Some? {
        LookupSome(n.statics[p[0]], p[1..]);
        var x := Lookup(n.statics[p[0]], p[1..]).value;
        assert Tail(f.route) == x.route && f.caps == x.caps;
      } else if p[0] != "" && n.param.Some? && Lookup(n.param.value, p[1..]).Some? {
        LookupSome(n.param.value, p[1..]);
        assert Tail(f.route) == Lookup(n.param.value, p[1..]).value.route;
      } else {
        assert f == Found(Route([], true), n.wild.value, [Join(p)]);
      }
    }
  }

  lemma LookupBest(n: Node, p: seq<string>, r: Route)
    requires Lookup(n, p).Some? && Get(n, r).Some? && Match(r, p).Some?
    ensures var f := Lookup(n, p).value; r == f.route || Better(f.route, r)
    decreases |p|
  {
    if p != [] {
      var f := Lookup(n, p).value;
      if p[0] in n.statics && Lookup(n.statics[p[0]], p[1..]).Some? {
        var c := n.statics[p[0]];
        assert Tail(f.route) == Lookup(c, p[1..]).value.route;
        if r.segs != [] && r.segs[0].Static? {
          LookupBest(c, p[1..], Tail(r));
          if Tail(r) == Tail(f.route) { Eta(r, f.route); }
        }
      } else {
        if r.segs != [] && r.segs[0].Static? { LookupNone(n.statics[p[0]], p[1..], Tail(r)); }
        if p[0] != "" && n.param.Some? && Lookup(n.param.value, p[1..]).Some? {
          var c := n.param.value;
          assert Tail(f.route) == Lookup(c, p[1..]).value.route;
          if r.segs != [] {
            LookupBest(c, p[1..], Tail(r));
            if Tail(r) == Tail(f.route) { Eta(r, f.route); }
          }
        } else if r.segs != [] {
          LookupNone(n.param.value, p[1..], Tail(r));
        }
      }
    }
  }

  // ---------------------------------------------------------------- main theorems

  // T1. The trie returns exactly what the specification returns, captures included.
  lemma TrieEqualsSpec(es: seq<Entry>, p: seq<string>)
    requires Build(es).Ok?
    ensures Lookup(Build(es).root, p) == Spec(es, p)
  {
    var n := Build(es).root;
    BuildGet(es);
    SpecIsBest(es, p);
    var l := Lookup(n, p);
    if l.None? {
      if Spec(es, p).Some? {
        var f := Spec(es, p).value;
        assert Get(n, f.route) == Some(f.id);
        LookupNone(n, p, f.route);
      }
    } else {
      LookupSome(n, p);
      var f := l.value;
      assert Entry(f.route, f.id) in es;
      forall e | e in es && Match(e.route, p).Some? ensures e.route == f.route || Better(f.route, e.route) {
        assert Entry(e.route, e.id) in es;
        assert Get(n, e.route) == Some(e.id);
        LookupBest(n, p, e.route);
      }
      assert IsBest(es, p, f);
      BestUnique(es, p, f, Spec(es, p).value);
    }
  }

  // T2. The order of registration never changes a result.
  lemma OrderIrrelevant(es: seq<Entry>, fs: seq<Entry>, p: seq<string>)
    requires Distinct(es) && Distinct(fs) && forall e :: e in es <==> e in fs
    ensures Spec(es, p) == Spec(fs, p)
  {
    SpecIsBest(es, p);
    SpecIsBest(fs, p);
    if Spec(es, p).Some? && Spec(fs, p).Some? {
      assert IsBest(fs, p, Spec(es, p).value);
      BestUnique(fs, p, Spec(es, p).value, Spec(fs, p).value);
    } else if Spec(es, p).Some? {
      assert Entry(Spec(es, p).value.route, Spec(es, p).value.id) in fs;
    } else if Spec(fs, p).Some? {
      assert Entry(Spec(fs, p).value.route, Spec(fs, p).value.id) in es;
    }
  }

  // T3. A fully static route that matches always wins, so a hash map may be tried first.
  lemma StaticWins(es: seq<Entry>, p: seq<string>, e: Entry)
    requires Distinct(es) && e in es && Match(e.route, p).Some?
    requires !e.route.wild && forall s :: s in e.route.segs ==> s.Static?
    ensures Spec(es, p) == Some(Found(e.route, e.id, []))
  {
    StaticCaps(e.route, p);
    var f := Found(e.route, e.id, []);
    forall x | x in es && Match(x.route, p).Some? ensures x.route == e.route || Better(e.route, x.route) {
      if x.route != e.route { Trichotomy(e.route, x.route, p); NothingBeatsStatic(x.route, e.route); }
    }
    assert IsBest(es, p, f);
    SpecIsBest(es, p);
    BestUnique(es, p, f, Spec(es, p).value);
  }

  lemma StaticCaps(r: Route, p: seq<string>)
    requires Match(r, p).Some? && !r.wild && forall s :: s in r.segs ==> s.Static?
    ensures Match(r, p) == Some([])
    decreases |p|
  { if r.segs != [] { assert r.segs[0] in r.segs; StaticCaps(Tail(r), p[1..]); } }

  lemma NothingBeatsStatic(a: Route, b: Route)
    requires !b.wild && forall s :: s in b.segs ==> s.Static?
    ensures !Better(a, b)
    decreases |a.segs|
  {
    if a.segs != [] && b.segs != [] {
      assert b.segs[0] in b.segs;
      if a.segs[0] == b.segs[0] { NothingBeatsStatic(Tail(a), Tail(b)); }
    }
  }

  // An empty static segment is only allowed as a trailing slash.
  predicate Valid(r: Route) {
    forall i :: 0 <= i < |r.segs| && r.segs[i] == Static("") ==> !r.wild && i == |r.segs| - 1
  }

  function Fresh(n: nat): (s: string)
    ensures |s| == n
  { if n == 0 then "" else "x" + Fresh(n - 1) }

  function Witness(r: Route, novel: string): seq<string>
    decreases |r.segs|
  {
    if r.segs == [] then (if r.wild then ["", "x"] else [])
    else [if r.segs[0].Static? then r.segs[0].s else novel] + Witness(Tail(r), novel)
  }

  ghost predicate Shorter(r: Route, k: nat) { forall s :: s in r.segs && s.Static? ==> |s.s| < k }

  lemma WitnessMatches(r: Route, novel: string)
    requires novel != ""
    ensures Match(r, Witness(r, novel)).Some?
    decreases |r.segs|
  { if r.segs != [] { WitnessMatches(Tail(r), novel); assert Witness(r, novel)[1..] == Witness(Tail(r), novel); } }

  lemma WitnessPlain(r: Route, novel: string)
    requires novel != "" && Valid(r) && !r.wild
    ensures |Witness(r, novel)| == |r.segs|
    ensures forall i :: 0 <= i < |r.segs| - 1 ==> Witness(r, novel)[i] != ""
    decreases |r.segs|
  {
    if r.segs != [] {
      ValidTail(r);
      WitnessPlain(Tail(r), novel);
      forall i | 0 <= i < |r.segs| - 1 ensures Witness(r, novel)[i] != "" {
        if i > 0 { assert Witness(r, novel)[i] == Witness(Tail(r), novel)[i - 1]; }
      }
    }
  }

  lemma WitnessWins(r: Route, q: Route, novel: string)
    requires novel != "" && Valid(r) && Valid(q) && Shorter(q, |novel|)
    requires q != r && Match(q, Witness(r, novel)).Some?
    ensures Better(r, q)
    decreases |r.segs|
  {
    var w := Witness(r, novel);
    if q.segs != [] { assert q.segs[0] in q.segs; }
    if r.segs != [] && q.segs != [] {
      assert w[1..] == Witness(Tail(r), novel);
      if r.segs[0] == q.segs[0] {
        if Tail(r) == Tail(q) { Eta(r, q); }
        ValidTail(r); ValidTail(q);
        assert Shorter(Tail(q), |novel|);
        WitnessWins(Tail(r), Tail(q), novel);
      }
    } else if r.segs == [] && r.wild && q.segs != [] {
      assert q.segs[0] == Static("");
      assert |q.segs| == 1 && !q.wild;
      assert w[1..] == ["x"];
    }
  }

  lemma ValidTail(r: Route)
    requires Valid(r) && r.segs != []
    ensures Valid(Tail(r))
  {
    forall i | 0 <= i < |r.segs| - 1 && Tail(r).segs[i] == Static("")
      ensures !r.wild && i == |r.segs| - 2
    { assert r.segs[i + 1] == Static(""); }
  }

  function Longest(segs: seq<Seg>): nat {
    if segs == [] then 0 else
      var a := if segs[0].Static? then |segs[0].s| else 0;
      var b := Longest(segs[1..]); if a > b then a else b
  }
  function LongestAll(es: seq<Entry>): nat {
    if es == [] then 0 else
      var a := Longest(es[0].route.segs); var b := LongestAll(es[1..]); if a > b then a else b
  }
  lemma LongestBound(segs: seq<Seg>)
    ensures forall s :: s in segs && s.Static? ==> |s.s| <= Longest(segs)
  { if segs != [] { LongestBound(segs[1..]); assert forall s :: s in segs <==> s == segs[0] || s in segs[1..]; } }
  lemma LongestAllBound(es: seq<Entry>)
    ensures forall e, s :: e in es && s in e.route.segs && s.Static? ==> |s.s| <= LongestAll(es)
  {
    if es != [] {
      LongestAllBound(es[1..]); LongestBound(es[0].route.segs);
      assert forall e :: e in es <==> e == es[0] || e in es[1..];
    }
  }

  // T4. A table that builds has no dead route: each one is the answer for some path.
  lemma NoDeadRoute(es: seq<Entry>, e: Entry) returns (p: seq<string>)
    requires Build(es).Ok? && e in es && forall x :: x in es ==> Valid(x.route)
    ensures Spec(es, p).Some? && Spec(es, p).value.id == e.id && Spec(es, p).value.route == e.route
    // Without a catch-all, the path has no empty segment inside, which a server would refuse.
    ensures !e.route.wild ==> forall i :: 0 <= i < |p| - 1 ==> p[i] != ""
  {
    BuildGet(es);
    LongestAllBound(es);
    var novel := Fresh(LongestAll(es) + 1);
    p := Witness(e.route, novel);
    WitnessMatches(e.route, novel);
    if !e.route.wild { WitnessPlain(e.route, novel); }
    var f := Found(e.route, e.id, Match(e.route, p).value);
    forall x | x in es && Match(x.route, p).Some? ensures x.route == e.route || Better(e.route, x.route) {
      if x.route != e.route {
        assert Shorter(x.route, |novel|);
        WitnessWins(e.route, x.route, novel);
      }
    }
    assert IsBest(es, p, f);
    SpecIsBest(es, p);
    BestUnique(es, p, f, Spec(es, p).value);
  }

  // ---------------------------------------------------------------- cost

  // Nodes entered by Lookup, counting every backtrack.
  function Visits(n: Node, p: seq<string>): nat
    decreases |p|
  {
    if p == [] then 1 else
      var a := if p[0] in n.statics then Visits(n.statics[p[0]], p[1..]) else 0;
      if p[0] in n.statics && Lookup(n.statics[p[0]], p[1..]).Some? then 1 + a
      else 1 + a + (if p[0] != "" && n.param.Some? then Visits(n.param.value, p[1..]) else 0)
  }

  ghost function Size(n: Node): nat
    decreases n, 1, 0
  {
    1 + (match n.param case Some(c) => Size(c) case None => 0) + SumSize(n, n.statics.Keys)
  }

  ghost function SumSize(n: Node, ks: set<string>): nat
    requires ks <= n.statics.Keys
    decreases n, 0, |ks|
  {
    if ks == {} then 0 else
      var k :| k in ks;
      Size(n.statics[k]) + SumSize(n, ks - {k})
  }

  lemma SumSizeAtLeast(n: Node, ks: set<string>, k: string)
    requires ks <= n.statics.Keys && k in ks
    ensures Size(n.statics[k]) <= SumSize(n, ks)
    decreases |ks|
  {
    var c :| c in ks && SumSize(n, ks) == Size(n.statics[c]) + SumSize(n, ks - {c});
    if c != k { SumSizeAtLeast(n, ks - {c}, k); }
  }

  // T5. Work is bounded by the size of the route table, whatever the request path is.
  lemma VisitsBounded(n: Node, p: seq<string>)
    ensures Visits(n, p) <= Size(n)
    decreases |p|
  {
    if p != [] {
      if p[0] in n.statics {
        VisitsBounded(n.statics[p[0]], p[1..]);
        SumSizeAtLeast(n, n.statics.Keys, p[0]);
      }
      if n.param.Some? { VisitsBounded(n.param.value, p[1..]); }
    }
  }
}
