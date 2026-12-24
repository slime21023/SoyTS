// One spelling per path. Requests are rewritten to it, or refused, before anything looks at them.
include "Http.dfy"

module Path {
  import opened Router

  type Byte = n: nat | n < 256

  // Characters that appear as themselves in a path segment. All others are percent-encoded.
  predicate Literal(c: char) {
    || 'a' <= c <= 'z' || 'A' <= c <= 'Z' || '0' <= c <= '9'
    || c in "-._~!$&'()+,;=:@|[]^*"
  }

  function HexDigit(n: nat): char
    requires n < 16
  { "0123456789ABCDEF"[n] }

  function HexValue(c: char): Option<nat> {
    if '0' <= c <= '9' then Some((c - '0') as nat)
    else if 'A' <= c <= 'F' then Some((c - 'A') as nat + 10)
    else if 'a' <= c <= 'f' then Some((c - 'a') as nat + 10)
    else None
  }

  // The bytes a segment stands for. None for broken escapes, control characters and characters
  // that must be encoded. (That the bytes are UTF-8 is left to the implementation.)
  function Decode(s: string): Option<seq<Byte>> {
    if s == "" then Some([])
    else if s[0] == '%' then
      if |s| < 3 || HexValue(s[1]).None? || HexValue(s[2]).None? then None
      else
        var b := HexValue(s[1]).value * 16 + HexValue(s[2]).value;
        if b < 32 || b >= 256 || b == 127 then None
        else match Decode(s[3..]) case None => None case Some(rest) => Some([b] + rest)
    else if !Literal(s[0]) then None
    else match Decode(s[1..]) case None => None case Some(rest) => Some([s[0] as nat] + rest)
  }

  function Encode(b: seq<Byte>): string {
    if b == [] then ""
    else if b[0] < 128 && Literal(b[0] as char) then [b[0] as char] + Encode(b[1..])
    else ['%', HexDigit(b[0] / 16), HexDigit(b[0] % 16)] + Encode(b[1..])
  }

  predicate Printable(b: seq<Byte>) { forall x :: x in b ==> x >= 32 && x != 127 }

  function CanonSeg(s: string): Option<string> {
    match Decode(s)
    case None => None
    case Some(b) => var c := Encode(b); if c == "." || c == ".." then None else Some(c)
  }

  // Empty segments are refused, except the last one: a trailing slash.
  function Canon(p: seq<string>): Option<seq<string>> {
    if p == [] then Some([])
    else if p[0] == "" && |p| > 1 then None
    else match (CanonSeg(p[0]), Canon(p[1..]))
      case (Some(s), Some(rest)) => Some([s] + rest)
      case _ => None
  }

  lemma DecodePrintable(s: string)
    requires Decode(s).Some?
    ensures Printable(Decode(s).value)
  {
    if s != "" {
      if s[0] == '%' { DecodePrintable(s[3..]); } else { DecodePrintable(s[1..]); }
    }
  }

  lemma HexRoundTrip(n: nat)
    requires n < 16
    ensures HexValue(HexDigit(n)) == Some(n)
  {}

  lemma DecodeEncode(b: seq<Byte>)
    requires Printable(b)
    ensures Decode(Encode(b)) == Some(b)
  {
    if b != [] {
      assert Printable(b[1..]) by { forall x | x in b[1..] ensures x in b {} }
      DecodeEncode(b[1..]);
      var e := Encode(b);
      if b[0] < 128 && Literal(b[0] as char) {
        assert e[1..] == Encode(b[1..]);
        assert e[0] == b[0] as char && (e[0] as nat) == b[0] && e[0] != '%';
        assert Decode(e) == Some([b[0]] + b[1..]);
        assert [b[0]] + b[1..] == b;
      } else {
        assert e[3..] == Encode(b[1..]);
        HexRoundTrip(b[0] / 16);
        HexRoundTrip(b[0] % 16);
        assert [b[0]] + b[1..] == b;
        assert b[0] in b;
      }
    }
  }

  // T14. Two spellings become the same exactly when they mean the same bytes.
  lemma OneSpelling(s: string, t: string)
    requires CanonSeg(s).Some? && CanonSeg(t).Some?
    ensures CanonSeg(s) == CanonSeg(t) <==> Decode(s) == Decode(t)
  {
    DecodePrintable(s); DecodeEncode(Decode(s).value);
    DecodePrintable(t); DecodeEncode(Decode(t).value);
  }

  // T15. Rewriting twice changes nothing, so it does not matter whether a proxy did it before.
  lemma Stable(p: seq<string>)
    requires Canon(p).Some?
    ensures Canon(Canon(p).value) == Canon(p)
  {
    if p != [] {
      Stable(p[1..]);
      DecodePrintable(p[0]); DecodeEncode(Decode(p[0]).value);
      var c := Canon(p).value;
      assert c[1..] == Canon(p[1..]).value;
      assert |p| > 1 ==> p[0] != "";
      assert p[0] != "" ==> c[0] != "";
      SameLength(p[1..]);
    }
  }

  lemma SameLength(p: seq<string>)
    requires Canon(p).Some?
    ensures |Canon(p).value| == |p|
  { if p != [] { SameLength(p[1..]); } }

  // Decoding never creates a segment boundary: an encoded slash stays encoded.
  lemma NoNewSlash(b: seq<Byte>)
    ensures '/' !in Encode(b)
  { if b != [] { NoNewSlash(b[1..]); } }
}
