// Dafny program Path.dfy compiled into JavaScript
// Copyright by the contributors to the Dafny Project
// SPDX-License-Identifier: MIT

const BigNumber = require('bignumber.js');
BigNumber.config({ MODULO_MODE: BigNumber.EUCLID })
let _dafny = (function() {
  let $module = {};
  $module.areEqual = function(a, b) {
    if (typeof a === 'string' && b instanceof _dafny.Seq) {
      // Seq.equals(string) works as expected,
      // and the catch-all else block handles that direction.
      // But the opposite direction doesn't work; handle it here.
      return b.equals(a);
    } else if (typeof a === 'number' && BigNumber.isBigNumber(b)) {
      // This conditional would be correct even without the `typeof a` part,
      // but in most cases it's probably faster to short-circuit on a `typeof`
      // than to call `isBigNumber`. (But it remains to properly test this.)
      return b.isEqualTo(a);
    } else if (typeof a !== 'object' || a === null || b === null) {
      return a === b;
    } else if (BigNumber.isBigNumber(a)) {
      return a.isEqualTo(b);
    } else if (a._tname !== undefined || (Array.isArray(a) && a.constructor.name == "Array")) {
      return a === b;  // pointer equality
    } else {
      return a.equals(b);  // value-type equality
    }
  }
  $module.toString = function(a) {
    if (a === null) {
      return "null";
    } else if (typeof a === "number") {
      return a.toFixed();
    } else if (BigNumber.isBigNumber(a)) {
      return a.toFixed();
    } else if (a._tname !== undefined) {
      return a._tname;
    } else {
      return a.toString();
    }
  }
  $module.escapeCharacter = function(cp) {
    let s = String.fromCodePoint(cp.value)
    switch (s) {
      case '\n': return "\\n";
      case '\r': return "\\r";
      case '\t': return "\\t";
      case '\0': return "\\0";
      case '\'': return "\\'";
      case '\"': return "\\\"";
      case '\\': return "\\\\";
      default: return s;
    };
  }
  $module.NewObject = function() {
    return { _tname: "object" };
  }
  $module.InstanceOfTrait = function(obj, trait) {
    return obj._parentTraits !== undefined && obj._parentTraits().includes(trait);
  }
  $module.Rtd_bool = class {
    static get Default() { return false; }
  }
  $module.Rtd_char = class {
    static get Default() { return 'D'; }  // See CharType.DefaultValue in Dafny source code
  }
  $module.Rtd_codepoint = class {
    static get Default() { return new _dafny.CodePoint('D'.codePointAt(0)); }
  }
  $module.Rtd_int = class {
    static get Default() { return BigNumber(0); }
  }
  $module.Rtd_number = class {
    static get Default() { return 0; }
  }
  $module.Rtd_ref = class {
    static get Default() { return null; }
  }
  $module.Rtd_array = class {
    static get Default() { return []; }
  }
  $module.ZERO = new BigNumber(0);
  $module.ONE = new BigNumber(1);
  $module.NUMBER_LIMIT = new BigNumber(0x20).multipliedBy(0x1000000000000);  // 2^53
  $module.Tuple = class Tuple extends Array {
    constructor(...elems) {
      super(...elems);
    }
    toString() {
      return "(" + arrayElementsToString(this) + ")";
    }
    equals(other) {
      if (this === other) {
        return true;
      }
      for (let i = 0; i < this.length; i++) {
        if (!_dafny.areEqual(this[i], other[i])) {
          return false;
        }
      }
      return true;
    }
    static Default(...values) {
      return Tuple.of(...values);
    }
    static Rtd(...rtdArgs) {
      return {
        Default: Tuple.from(rtdArgs, rtd => rtd.Default)
      };
    }
  }
  $module.Set = class Set extends Array {
    constructor() {
      super();
    }
    static get Default() {
      return Set.Empty;
    }
    toString() {
      return "{" + arrayElementsToString(this) + "}";
    }
    static get Empty() {
      if (this._empty === undefined) {
        this._empty = new Set();
      }
      return this._empty;
    }
    static fromElements(...elmts) {
      let s = new Set();
      for (let k of elmts) {
        s.add(k);
      }
      return s;
    }
    contains(k) {
      for (let i = 0; i < this.length; i++) {
        if (_dafny.areEqual(this[i], k)) {
          return true;
        }
      }
      return false;
    }
    add(k) {  // mutates the Set; use only during construction
      if (!this.contains(k)) {
        this.push(k);
      }
    }
    equals(other) {
      if (this === other) {
        return true;
      } else if (this.length !== other.length) {
        return false;
      }
      for (let e of this) {
        if (!other.contains(e)) {
          return false;
        }
      }
      return true;
    }
    get Elements() {
      return this;
    }
    Union(that) {
      if (this.length === 0) {
        return that;
      } else if (that.length === 0) {
        return this;
      } else {
        let s = Set.of(...this);
        for (let k of that) {
          s.add(k);
        }
        return s;
      }
    }
    Intersect(that) {
      if (this.length === 0) {
        return this;
      } else if (that.length === 0) {
        return that;
      } else {
        let s = new Set();
        for (let k of this) {
          if (that.contains(k)) {
            s.push(k);
          }
        }
        return s;
      }
    }
    Difference(that) {
      if (this.length == 0 || that.length == 0) {
        return this;
      } else {
        let s = new Set();
        for (let k of this) {
          if (!that.contains(k)) {
            s.push(k);
          }
        }
        return s;
      }
    }
    IsDisjointFrom(that) {
      for (let k of this) {
        if (that.contains(k)) {
          return false;
        }
      }
      return true;
    }
    IsSubsetOf(that) {
      if (that.length < this.length) {
        return false;
      }
      for (let k of this) {
        if (!that.contains(k)) {
          return false;
        }
      }
      return true;
    }
    IsProperSubsetOf(that) {
      if (that.length <= this.length) {
        return false;
      }
      for (let k of this) {
        if (!that.contains(k)) {
          return false;
        }
      }
      return true;
    }
    get AllSubsets() {
      return this.AllSubsets_();
    }
    *AllSubsets_() {
      // Start by putting all set elements into a list, but don't include null
      let elmts = Array.of(...this);
      let n = elmts.length;
      let which = new Array(n);
      which.fill(false);
      let a = [];
      while (true) {
        yield Set.of(...a);
        // "add 1" to "which", as if doing a carry chain.  For every digit changed, change the membership of the corresponding element in "a".
        let i = 0;
        for (; i < n && which[i]; i++) {
          which[i] = false;
          // remove elmts[i] from a
          for (let j = 0; j < a.length; j++) {
            if (_dafny.areEqual(a[j], elmts[i])) {
              // move the last element of a into slot j
              a[j] = a[-1];
              a.pop();
              break;
            }
          }
        }
        if (i === n) {
          // we have cycled through all the subsets
          break;
        }
        which[i] = true;
        a.push(elmts[i]);
      }
    }
  }
  $module.MultiSet = class MultiSet extends Array {
    constructor() {
      super();
    }
    static get Default() {
      return MultiSet.Empty;
    }
    toString() {
      let s = "multiset{";
      let sep = "";
      for (let e of this) {
        let [k, n] = e;
        let ks = _dafny.toString(k);
        while (!n.isZero()) {
          n = n.minus(1);
          s += sep + ks;
          sep = ", ";
        }
      }
      s += "}";
      return s;
    }
    static get Empty() {
      if (this._empty === undefined) {
        this._empty = new MultiSet();
      }
      return this._empty;
    }
    static fromElements(...elmts) {
      let s = new MultiSet();
      for (let e of elmts) {
        s.add(e, _dafny.ONE);
      }
      return s;
    }
    static FromArray(arr) {
      let s = new MultiSet();
      for (let e of arr) {
        s.add(e, _dafny.ONE);
      }
      return s;
    }
    cardinality() {
      let c = _dafny.ZERO;
      for (let e of this) {
        let [k, n] = e;
        c = c.plus(n);
      }
      return c;
    }
    clone() {
      let s = new MultiSet();
      for (let e of this) {
        let [k, n] = e;
        s.push([k, n]);  // make sure to create a new array [k, n] here
      }
      return s;
    }
    findIndex(k) {
      for (let i = 0; i < this.length; i++) {
        if (_dafny.areEqual(this[i][0], k)) {
          return i;
        }
      }
      return this.length;
    }
    get(k) {
      let i = this.findIndex(k);
      if (i === this.length) {
        return _dafny.ZERO;
      } else {
        return this[i][1];
      }
    }
    contains(k) {
      return !this.get(k).isZero();
    }
    add(k, n) {
      let i = this.findIndex(k);
      if (i === this.length) {
        this.push([k, n]);
      } else {
        let m = this[i][1];
        this[i] = [k, m.plus(n)];
      }
    }
    update(k, n) {
      let i = this.findIndex(k);
      if (i < this.length && this[i][1].isEqualTo(n)) {
        return this;
      } else if (i === this.length && n.isZero()) {
        return this;
      } else if (i === this.length) {
        let m = this.slice();
        m.push([k, n]);
        return m;
      } else {
        let m = this.slice();
        m[i] = [k, n];
        return m;
      }
    }
    equals(other) {
      if (this === other) {
        return true;
      }
      for (let e of this) {
        let [k, n] = e;
        let m = other.get(k);
        if (!n.isEqualTo(m)) {
          return false;
        }
      }
      return this.cardinality().isEqualTo(other.cardinality());
    }
    get Elements() {
      return this.Elements_();
    }
    *Elements_() {
      for (let i = 0; i < this.length; i++) {
        let [k, n] = this[i];
        while (!n.isZero()) {
          yield k;
          n = n.minus(1);
        }
      }
    }
    get UniqueElements() {
      return this.UniqueElements_();
    }
    *UniqueElements_() {
      for (let e of this) {
        let [k, n] = e;
        if (!n.isZero()) {
          yield k;
        }
      }
    }
    Union(that) {
      if (this.length === 0) {
        return that;
      } else if (that.length === 0) {
        return this;
      } else {
        let s = this.clone();
        for (let e of that) {
          let [k, n] = e;
          s.add(k, n);
        }
        return s;
      }
    }
    Intersect(that) {
      if (this.length === 0) {
        return this;
      } else if (that.length === 0) {
        return that;
      } else {
        let s = new MultiSet();
        for (let e of this) {
          let [k, n] = e;
          let m = that.get(k);
          if (!m.isZero()) {
            s.push([k, m.isLessThan(n) ? m : n]);
          }
        }
        return s;
      }
    }
    Difference(that) {
      if (this.length === 0 || that.length === 0) {
        return this;
      } else {
        let s = new MultiSet();
        for (let e of this) {
          let [k, n] = e;
          let d = n.minus(that.get(k));
          if (d.isGreaterThan(0)) {
            s.push([k, d]);
          }
        }
        return s;
      }
    }
    IsDisjointFrom(that) {
      let intersection = this.Intersect(that);
      return intersection.cardinality().isZero();
    }
    IsSubsetOf(that) {
      for (let e of this) {
        let [k, n] = e;
        let m = that.get(k);
        if (!n.isLessThanOrEqualTo(m)) {
          return false;
        }
      }
      return true;
    }
    IsProperSubsetOf(that) {
      return this.IsSubsetOf(that) && this.cardinality().isLessThan(that.cardinality());
    }
  }
  $module.CodePoint = class CodePoint {
    constructor(value) {
      this.value = value
    }
    equals(other) {
      if (this === other) {
        return true;
      }
      return this.value === other.value
    }
    isLessThan(other) {
      return this.value < other.value
    }
    isLessThanOrEqual(other) {
      return this.value <= other.value
    }
    toString() {
      return "'" + $module.escapeCharacter(this) + "'";
    }
    static isCodePoint(i) {
      return (
        (_dafny.ZERO.isLessThanOrEqualTo(i) && i.isLessThan(new BigNumber(0xD800))) ||
        (new BigNumber(0xE000).isLessThanOrEqualTo(i) && i.isLessThan(new BigNumber(0x11_0000))))
    }
  }
  $module.Seq = class Seq extends Array {
    constructor(...elems) {
      super(...elems);
    }
    static get Default() {
      return Seq.of();
    }
    static Create(n, init) {
      return Seq.from({length: n}, (_, i) => init(new BigNumber(i)));
    }
    static UnicodeFromString(s) {
      return new Seq(...([...s].map(c => new _dafny.CodePoint(c.codePointAt(0)))))
    }
    toString() {
      return "[" + arrayElementsToString(this) + "]";
    }
    toVerbatimString(asLiteral) {
      if (asLiteral) {
        return '"' + this.map(c => _dafny.escapeCharacter(c)).join("") + '"';
      } else {
        return this.map(c => String.fromCodePoint(c.value)).join("");
      }
    }
    static update(s, i, v) {
      if (typeof s === "string") {
        let p = s.slice(0, i);
        let q = s.slice(i.toNumber() + 1);
        return p.concat(v, q);
      } else {
        let t = s.slice();
        t[i] = v;
        return t;
      }
    }
    equals(other) {
      if (this === other) {
        return true;
      } else if (this.length !== other.length) {
        return false;
      }
      for (let i = 0; i < this.length; i++) {
        if (!_dafny.areEqual(this[i], other[i])) {
          return false;
        }
      }
      return true;
    }
    static contains(s, k) {
      if (typeof s === "string") {
        return s.includes(k);
      } else {
        for (let x of s) {
          if (_dafny.areEqual(x, k)) {
            return true;
          }
        }
        return false;
      }
    }
    get Elements() {
      return this;
    }
    get UniqueElements() {
      return _dafny.Set.fromElements(...this);
    }
    static Concat(a, b) {
      if (typeof a === "string" || typeof b === "string") {
        // string concatenation, so make sure both operands are strings before concatenating
        if (typeof a !== "string") {
          // a must be a Seq
          a = a.join("");
        }
        if (typeof b !== "string") {
          // b must be a Seq
          b = b.join("");
        }
        return a + b;
      } else {
        // ordinary concatenation
        let r = Seq.of(...a);
        r.push(...b);
        return r;
      }
    }
    static JoinIfPossible(x) {
      try { return x.join(""); } catch(_error) { return x; }
    }
    static IsPrefixOf(a, b) {
      if (b.length < a.length) {
        return false;
      }
      for (let i = 0; i < a.length; i++) {
        if (!_dafny.areEqual(a[i], b[i])) {
          return false;
        }
      }
      return true;
    }
    static IsProperPrefixOf(a, b) {
      if (b.length <= a.length) {
        return false;
      }
      for (let i = 0; i < a.length; i++) {
        if (!_dafny.areEqual(a[i], b[i])) {
          return false;
        }
      }
      return true;
    }
  }
  $module.Map = class Map extends Array {
    constructor() {
      super();
    }
    static get Default() {
      return Map.of();
    }
    toString() {
      return "map[" + this.map(maplet => _dafny.toString(maplet[0]) + " := " + _dafny.toString(maplet[1])).join(", ") + "]";
    }
    static get Empty() {
      if (this._empty === undefined) {
        this._empty = new Map();
      }
      return this._empty;
    }
    findIndex(k) {
      for (let i = 0; i < this.length; i++) {
        if (_dafny.areEqual(this[i][0], k)) {
          return i;
        }
      }
      return this.length;
    }
    get(k) {
      let i = this.findIndex(k);
      if (i === this.length) {
        return undefined;
      } else {
        return this[i][1];
      }
    }
    contains(k) {
      return this.findIndex(k) < this.length;
    }
    update(k, v) {
      let m = this.slice();
      m.updateUnsafe(k, v);
      return m;
    }
    // Similar to update, but make the modification in-place.
    // Meant to be used in the map constructor.
    updateUnsafe(k, v) {
      let m = this;
      let i = m.findIndex(k);
      m[i] = [k, v];
      return m;
    }
    equals(other) {
      if (this === other) {
        return true;
      } else if (this.length !== other.length) {
        return false;
      }
      for (let e of this) {
        let [k, v] = e;
        let w = other.get(k);
        if (w === undefined || !_dafny.areEqual(v, w)) {
          return false;
        }
      }
      return true;
    }
    get Keys() {
      let s = new _dafny.Set();
      for (let e of this) {
        let [k, v] = e;
        s.push(k);
      }
      return s;
    }
    get Values() {
      let s = new _dafny.Set();
      for (let e of this) {
        let [k, v] = e;
        s.add(v);
      }
      return s;
    }
    get Items() {
      let s = new _dafny.Set();
      for (let e of this) {
        let [k, v] = e;
        s.push(_dafny.Tuple.of(k, v));
      }
      return s;
    }
    Merge(that) {
      let m = that.slice();
      for (let e of this) {
        let [k, v] = e;
        let i = m.findIndex(k);
        if (i == m.length) {
          m[i] = [k, v];
        }
      }
      return m;
    }
    Subtract(keys) {
      if (this.length === 0 || keys.length === 0) {
        return this;
      }
      let m = new Map();
      for (let e of this) {
        let [k, v] = e;
        if (!keys.contains(k)) {
          m[m.length] = e;
        }
      }
      return m;
    }
  }
  $module.newArray = function(initValue, ...dims) {
    return { dims: dims, elmts: buildArray(initValue, ...dims) };
  }
  $module.BigOrdinal = class BigOrdinal {
    static get Default() {
      return _dafny.ZERO;
    }
    static IsLimit(ord) {
      return ord.isZero();
    }
    static IsSucc(ord) {
      return ord.isGreaterThan(0);
    }
    static Offset(ord) {
      return ord;
    }
    static IsNat(ord) {
      return true;  // at run time, every ORDINAL is a natural number
    }
  }
  $module.BigRational = class BigRational {
    static get ZERO() {
      if (this._zero === undefined) {
        this._zero = new BigRational(_dafny.ZERO);
      }
      return this._zero;
    }
    constructor (n, d) {
      // requires d === undefined || 1 <= d
      this.num = n;
      this.den = d === undefined ? _dafny.ONE : d;
      // invariant 1 <= den || (num == 0 && den == 0)
    }
    static get Default() {
      return _dafny.BigRational.ZERO;
    }
    // We need to deal with the special case `num == 0 && den == 0`, because
    // that's what C#'s default struct constructor will produce for BigRational. :(
    // To deal with it, we ignore `den` when `num` is 0.
    toString() {
      if (this.num.isZero() || this.den.isEqualTo(1)) {
        return this.num.toFixed() + ".0";
      }
      let answer = this.dividesAPowerOf10(this.den);
      if (answer !== undefined) {
        let n = this.num.multipliedBy(answer[0]);
        let log10 = answer[1];
        let sign, digits;
        if (this.num.isLessThan(0)) {
          sign = "-"; digits = n.negated().toFixed();
        } else {
          sign = ""; digits = n.toFixed();
        }
        if (log10 < digits.length) {
          let digitCount = digits.length - log10;
          return sign + digits.slice(0, digitCount) + "." + digits.slice(digitCount);
        } else {
          return sign + "0." + "0".repeat(log10 - digits.length) + digits;
        }
      } else {
        return "(" + this.num.toFixed() + ".0 / " + this.den.toFixed() + ".0)";
      }
    }
    isPowerOf10(x) {
      if (x.isZero()) {
        return undefined;
      }
      let log10 = 0;
      while (true) {  // invariant: x != 0 && x * 10^log10 == old(x)
        if (x.isEqualTo(1)) {
          return log10;
        } else if (x.mod(10).isZero()) {
          log10++;
          x = x.dividedToIntegerBy(10);
        } else {
          return undefined;
        }
      }
    }
    dividesAPowerOf10(i) {
      let factor = _dafny.ONE;
      let log10 = 0;
      if (i.isLessThanOrEqualTo(_dafny.ZERO)) {
        return undefined;
      }

      // invariant: 1 <= i && i * 10^log10 == factor * old(i)
      while (i.mod(10).isZero()) {
        i = i.dividedToIntegerBy(10);
       log10++;
      }

      while (i.mod(5).isZero()) {
        i = i.dividedToIntegerBy(5);
        factor = factor.multipliedBy(2);
        log10++;
      }
      while (i.mod(2).isZero()) {
        i = i.dividedToIntegerBy(2);
        factor = factor.multipliedBy(5);
        log10++;
      }

      if (i.isEqualTo(_dafny.ONE)) {
        return [factor, log10];
      } else {
        return undefined;
      }
    }
    toBigNumber() {
      if (this.num.isZero() || this.den.isEqualTo(1)) {
        return this.num;
      } else if (this.num.isGreaterThan(0)) {
        return this.num.dividedToIntegerBy(this.den);
      } else {
        return this.num.minus(this.den).plus(1).dividedToIntegerBy(this.den);
      }
    }
    isInteger() {
      return this.equals(new _dafny.BigRational(this.toBigNumber(), _dafny.ONE));
    }
    // Returns values such that aa/dd == a and bb/dd == b.
    normalize(b) {
      let a = this;
      let aa, bb, dd;
      if (a.num.isZero()) {
        aa = a.num;
        bb = b.num;
        dd = b.den;
      } else if (b.num.isZero()) {
        aa = a.num;
        dd = a.den;
        bb = b.num;
      } else {
        let gcd = BigNumberGcd(a.den, b.den);
        let xx = a.den.dividedToIntegerBy(gcd);
        let yy = b.den.dividedToIntegerBy(gcd);
        // We now have a == a.num / (xx * gcd) and b == b.num / (yy * gcd).
        aa = a.num.multipliedBy(yy);
        bb = b.num.multipliedBy(xx);
        dd = a.den.multipliedBy(yy);
      }
      return [aa, bb, dd];
    }
    compareTo(that) {
      // simple things first
      let asign = this.num.isZero() ? 0 : this.num.isLessThan(0) ? -1 : 1;
      let bsign = that.num.isZero() ? 0 : that.num.isLessThan(0) ? -1 : 1;
      if (asign < 0 && 0 <= bsign) {
        return -1;
      } else if (asign <= 0 && 0 < bsign) {
        return -1;
      } else if (bsign < 0 && 0 <= asign) {
        return 1;
      } else if (bsign <= 0 && 0 < asign) {
        return 1;
      }
      let [aa, bb, dd] = this.normalize(that);
      if (aa.isLessThan(bb)) {
        return -1;
      } else if (aa.isEqualTo(bb)){
        return 0;
      } else {
        return 1;
      }
    }
    equals(that) {
      return this.compareTo(that) === 0;
    }
    isLessThan(that) {
      return this.compareTo(that) < 0;
    }
    isAtMost(that) {
      return this.compareTo(that) <= 0;
    }
    plus(b) {
      let [aa, bb, dd] = this.normalize(b);
      return new BigRational(aa.plus(bb), dd);
    }
    minus(b) {
      let [aa, bb, dd] = this.normalize(b);
      return new BigRational(aa.minus(bb), dd);
    }
    negated() {
      return new BigRational(this.num.negated(), this.den);
    }
    multipliedBy(b) {
      return new BigRational(this.num.multipliedBy(b.num), this.den.multipliedBy(b.den));
    }
    dividedBy(b) {
      let a = this;
      // Compute the reciprocal of b
      let bReciprocal;
      if (b.num.isGreaterThan(0)) {
        bReciprocal = new BigRational(b.den, b.num);
      } else {
        // this is the case b.num < 0
        bReciprocal = new BigRational(b.den.negated(), b.num.negated());
      }
      return a.multipliedBy(bReciprocal);
    }
  }
  $module.EuclideanDivisionNumber = function(a, b) {
    if (0 <= a) {
      if (0 <= b) {
        // +a +b: a/b
        return Math.floor(a / b);
      } else {
        // +a -b: -(a/(-b))
        return -Math.floor(a / -b);
      }
    } else {
      if (0 <= b) {
        // -a +b: -((-a-1)/b) - 1
        return -Math.floor((-a-1) / b) - 1;
      } else {
        // -a -b: ((-a-1)/(-b)) + 1
        return Math.floor((-a-1) / -b) + 1;
      }
    }
  }
  $module.EuclideanDivision = function(a, b) {
    if (a.isGreaterThanOrEqualTo(0)) {
      if (b.isGreaterThanOrEqualTo(0)) {
        // +a +b: a/b
        return a.dividedToIntegerBy(b);
      } else {
        // +a -b: -(a/(-b))
        return a.dividedToIntegerBy(b.negated()).negated();
      }
    } else {
      if (b.isGreaterThanOrEqualTo(0)) {
        // -a +b: -((-a-1)/b) - 1
        return a.negated().minus(1).dividedToIntegerBy(b).negated().minus(1);
      } else {
        // -a -b: ((-a-1)/(-b)) + 1
        return a.negated().minus(1).dividedToIntegerBy(b.negated()).plus(1);
      }
    }
  }
  $module.EuclideanModuloNumber = function(a, b) {
    let bp = Math.abs(b);
    if (0 <= a) {
      // +a: a % bp
      return a % bp;
    } else {
      // c = ((-a) % bp)
      // -a: bp - c if c > 0
      // -a: 0 if c == 0
      let c = (-a) % bp;
      return c === 0 ? c : bp - c;
    }
  }
  $module.ShiftLeft = function(b, n) {
    return b.multipliedBy(new BigNumber(2).exponentiatedBy(n));
  }
  $module.ShiftRight = function(b, n) {
    return b.dividedToIntegerBy(new BigNumber(2).exponentiatedBy(n));
  }
  $module.RotateLeft = function(b, n, w) {  // truncate(b << n) | (b >> (w - n))
    let x = _dafny.ShiftLeft(b, n).mod(new BigNumber(2).exponentiatedBy(w));
    let y = _dafny.ShiftRight(b, w - n);
    return x.plus(y);
  }
  $module.RotateRight = function(b, n, w) {  // (b >> n) | truncate(b << (w - n))
    let x = _dafny.ShiftRight(b, n);
    let y = _dafny.ShiftLeft(b, w - n).mod(new BigNumber(2).exponentiatedBy(w));;
    return x.plus(y);
  }
  $module.BitwiseAnd = function(a, b) {
    let r = _dafny.ZERO;
    const m = _dafny.NUMBER_LIMIT;  // 2^53
    let h = _dafny.ONE;
    while (!a.isZero() && !b.isZero()) {
      let a0 = a.mod(m);
      let b0 = b.mod(m);
      r = r.plus(h.multipliedBy(a0 & b0));
      a = a.dividedToIntegerBy(m);
      b = b.dividedToIntegerBy(m);
      h = h.multipliedBy(m);
    }
    return r;
  }
  $module.BitwiseOr = function(a, b) {
    let r = _dafny.ZERO;
    const m = _dafny.NUMBER_LIMIT;  // 2^53
    let h = _dafny.ONE;
    while (!a.isZero() && !b.isZero()) {
      let a0 = a.mod(m);
      let b0 = b.mod(m);
      r = r.plus(h.multipliedBy(a0 | b0));
      a = a.dividedToIntegerBy(m);
      b = b.dividedToIntegerBy(m);
      h = h.multipliedBy(m);
    }
    r = r.plus(h.multipliedBy(a | b));
    return r;
  }
  $module.BitwiseXor = function(a, b) {
    let r = _dafny.ZERO;
    const m = _dafny.NUMBER_LIMIT;  // 2^53
    let h = _dafny.ONE;
    while (!a.isZero() && !b.isZero()) {
      let a0 = a.mod(m);
      let b0 = b.mod(m);
      r = r.plus(h.multipliedBy(a0 ^ b0));
      a = a.dividedToIntegerBy(m);
      b = b.dividedToIntegerBy(m);
      h = h.multipliedBy(m);
    }
    r = r.plus(h.multipliedBy(a | b));
    return r;
  }
  $module.BitwiseNot = function(a, bits) {
    let r = _dafny.ZERO;
    let h = _dafny.ONE;
    for (let i = 0; i < bits; i++) {
      let bit = a.mod(2);
      if (bit.isZero()) {
        r = r.plus(h);
      }
      a = a.dividedToIntegerBy(2);
      h = h.multipliedBy(2);
    }
    return r;
  }
  $module.Quantifier = function(vals, frall, pred) {
    for (let u of vals) {
      if (pred(u) !== frall) { return !frall; }
    }
    return frall;
  }
  $module.PlusChar = function(a, b) {
    return String.fromCharCode(a.charCodeAt(0) + b.charCodeAt(0));
  }
  $module.UnicodePlusChar = function(a, b) {
    return new _dafny.CodePoint(a.value + b.value);
  }
  $module.MinusChar = function(a, b) {
    return String.fromCharCode(a.charCodeAt(0) - b.charCodeAt(0));
  }
  $module.UnicodeMinusChar = function(a, b) {
    return new _dafny.CodePoint(a.value - b.value);
  }
  $module.AllBooleans = function*() {
    yield false;
    yield true;
  }
  $module.AllChars = function*() {
    for (let i = 0; i < 0x10000; i++) {
      yield String.fromCharCode(i);
    }
  }
  $module.AllUnicodeChars = function*() {
    for (let i = 0; i < 0xD800; i++) {
      yield new _dafny.CodePoint(i);
    }
    for (let i = 0xE0000; i < 0x110000; i++) {
      yield new _dafny.CodePoint(i);
    }
  }
  $module.AllIntegers = function*() {
    yield _dafny.ZERO;
    for (let j = _dafny.ONE;; j = j.plus(1)) {
      yield j;
      yield j.negated();
    }
  }
  $module.IntegerRange = function*(lo, hi) {
    if (lo === null) {
      while (true) {
        hi = hi.minus(1);
        yield hi;
      }
    } else if (hi === null) {
      while (true) {
        yield lo;
        lo = lo.plus(1);
      }
    } else {
      while (lo.isLessThan(hi)) {
        yield lo;
        lo = lo.plus(1);
      }
    }
  }
  $module.SingleValue = function*(v) {
    yield v;
  }
  $module.HaltException = class HaltException extends Error {
    constructor(message) {
      super(message)
    }
  }
  $module.HandleHaltExceptions = function(f) {
    try {
      f()
    } catch (e) {
      if (e instanceof _dafny.HaltException) {
        process.stdout.write("[Program halted] " + e.message + "\n")
        process.exitCode = 1
      } else {
        throw e
      }
    }
  }
  $module.FromMainArguments = function(args) {
    var a = [...args];
    a.splice(0, 2, args[0] + " " + args[1]);
    return a;
  }
  $module.UnicodeFromMainArguments = function(args) {
    return $module.FromMainArguments(args).map(_dafny.Seq.UnicodeFromString);
  }
  return $module;

  // What follows are routines private to the Dafny runtime
  function buildArray(initValue, ...dims) {
    if (dims.length === 0) {
      return initValue;
    } else {
      let a = Array(dims[0].toNumber());
      let b = Array.from(a, (x) => buildArray(initValue, ...dims.slice(1)));
      return b;
    }
  }
  function arrayElementsToString(a) {
    // like `a.join(", ")`, but calling _dafny.toString(x) on every element x instead of x.toString()
    let s = "";
    let sep = "";
    for (let x of a) {
      s += sep + _dafny.toString(x);
      sep = ", ";
    }
    return s;
  }
  function BigNumberGcd(a, b){  // gcd of two non-negative BigNumber's
    while (true) {
      if (a.isZero()) {
        return b;
      } else if (b.isZero()) {
        return a;
      }
      if (a.isLessThan(b)) {
        b = b.modulo(a);
      } else {
        a = a.modulo(b);
      }
    }
  }
})();
// Dafny program systemModulePopulator.dfy compiled into JavaScript
let _System = (function() {
  let $module = {};

  $module.nat = class nat {
    constructor () {
    }
    static get Default() {
      return _dafny.ZERO;
    }
    static _Is(__source) {
      let _0_x = (__source);
      return (_dafny.ZERO).isLessThanOrEqualTo(_0_x);
    }
  };

  return $module;
})(); // end of module _System
let Router = (function() {
  let $module = {};

  $module.__default = class __default {
    constructor () {
      this._tname = "Router._default";
    }
    _parentTraits() {
      return [];
    }
    static Tail(r) {
      return Router.Route.create_Route(((r).dtor_segs).slice(_dafny.ONE), (r).dtor_wild);
    };
    static Split(s) {
      if (_dafny.areEqual(s, _dafny.Seq.UnicodeFromString(""))) {
        return _dafny.Seq.of(_dafny.Seq.UnicodeFromString(""));
      } else if (_dafny.areEqual((s)[_dafny.ZERO], new _dafny.CodePoint('/'.codePointAt(0)))) {
        return _dafny.Seq.Concat(_dafny.Seq.of(_dafny.Seq.UnicodeFromString("")), Router.__default.Split((s).slice(_dafny.ONE)));
      } else {
        let _0_r = Router.__default.Split((s).slice(_dafny.ONE));
        return _dafny.Seq.Concat(_dafny.Seq.of(_dafny.Seq.Concat(_dafny.Seq.of((s)[_dafny.ZERO]), (_0_r)[_dafny.ZERO])), (_0_r).slice(_dafny.ONE));
      }
    };
    static Join(p) {
      let _0___accumulator = _dafny.Seq.of();
      TAIL_CALL_START: while (true) {
        if ((new BigNumber((p).length)).isEqualTo(_dafny.ZERO)) {
          return _dafny.Seq.Concat(_0___accumulator, _dafny.Seq.UnicodeFromString(""));
        } else if ((new BigNumber((p).length)).isEqualTo(_dafny.ONE)) {
          return _dafny.Seq.Concat(_0___accumulator, (p)[_dafny.ZERO]);
        } else {
          _0___accumulator = _dafny.Seq.Concat(_0___accumulator, _dafny.Seq.Concat((p)[_dafny.ZERO], _dafny.Seq.UnicodeFromString("/")));
          let _in0 = (p).slice(_dafny.ONE);
          p = _in0;
          continue TAIL_CALL_START;
        }
      }
    };
    static Match(r, p) {
      if (_dafny.areEqual((r).dtor_segs, _dafny.Seq.of())) {
        if ((r).dtor_wild) {
          if (_dafny.areEqual(p, _dafny.Seq.of())) {
            return Router.Option.create_None();
          } else {
            return Router.Option.create_Some(_dafny.Seq.of(Router.__default.Join(p)));
          }
        } else if (_dafny.areEqual(p, _dafny.Seq.of())) {
          return Router.Option.create_Some(_dafny.Seq.of());
        } else {
          return Router.Option.create_None();
        }
      } else if (_dafny.areEqual(p, _dafny.Seq.of())) {
        return Router.Option.create_None();
      } else {
        let _source0 = ((r).dtor_segs)[_dafny.ZERO];
        {
          if (_source0.is_Static) {
            let _0_s = (_source0).s;
            if (_dafny.areEqual((p)[_dafny.ZERO], _0_s)) {
              return Router.__default.Match(Router.__default.Tail(r), (p).slice(_dafny.ONE));
            } else {
              return Router.Option.create_None();
            }
          }
        }
        {
          if (_dafny.areEqual((p)[_dafny.ZERO], _dafny.Seq.UnicodeFromString(""))) {
            return Router.Option.create_None();
          } else {
            let _source1 = Router.__default.Match(Router.__default.Tail(r), (p).slice(_dafny.ONE));
            {
              if (_source1.is_None) {
                return Router.Option.create_None();
              }
            }
            {
              let _1_c = (_source1).value;
              return Router.Option.create_Some(_dafny.Seq.Concat(_dafny.Seq.of((p)[_dafny.ZERO]), _1_c));
            }
          }
        }
      }
    };
    static Better(a, b) {
      TAIL_CALL_START: while (true) {
        if (_dafny.areEqual((a).dtor_segs, _dafny.Seq.of())) {
          return false;
        } else if (_dafny.areEqual((b).dtor_segs, _dafny.Seq.of())) {
          return (b).dtor_wild;
        } else if (_dafny.areEqual(((a).dtor_segs)[_dafny.ZERO], ((b).dtor_segs)[_dafny.ZERO])) {
          let _in0 = Router.__default.Tail(a);
          let _in1 = Router.__default.Tail(b);
          a = _in0;
          b = _in1;
          continue TAIL_CALL_START;
        } else {
          return ((((a).dtor_segs)[_dafny.ZERO]).is_Static) && ((((b).dtor_segs)[_dafny.ZERO]).is_Param);
        }
      }
    };
    static Spec(es, p) {
      if (_dafny.areEqual(es, _dafny.Seq.of())) {
        return Router.Option.create_None();
      } else {
        let _0_rest = Router.__default.Spec((es).slice(_dafny.ONE), p);
        let _source0 = Router.__default.Match(((es)[_dafny.ZERO]).dtor_route, p);
        {
          if (_source0.is_None) {
            return _0_rest;
          }
        }
        {
          let _1_c = (_source0).value;
          if (((_0_rest).is_None) || (Router.__default.Better(((es)[_dafny.ZERO]).dtor_route, ((_0_rest).dtor_value).dtor_route))) {
            return Router.Option.create_Some(Router.Found.create_Found(((es)[_dafny.ZERO]).dtor_route, ((es)[_dafny.ZERO]).dtor_id, _1_c));
          } else {
            return _0_rest;
          }
        }
      }
    };
    static Get(n, r) {
      TAIL_CALL_START: while (true) {
        if (_dafny.areEqual((r).dtor_segs, _dafny.Seq.of())) {
          if ((r).dtor_wild) {
            return (n).dtor_wild;
          } else {
            return (n).dtor_leaf;
          }
        } else {
          let _source0 = ((r).dtor_segs)[_dafny.ZERO];
          {
            if (_source0.is_Static) {
              let _0_s = (_source0).s;
              if (((n).dtor_statics).contains(_0_s)) {
                let _in0 = ((n).dtor_statics).get(_0_s);
                let _in1 = Router.__default.Tail(r);
                n = _in0;
                r = _in1;
                continue TAIL_CALL_START;
              } else {
                return Router.Option.create_None();
              }
            }
          }
          {
            if (((n).dtor_param).is_Some) {
              let _in2 = ((n).dtor_param).dtor_value;
              let _in3 = Router.__default.Tail(r);
              n = _in2;
              r = _in3;
              continue TAIL_CALL_START;
            } else {
              return Router.Option.create_None();
            }
          }
        }
      }
    };
    static Insert(n, r, id) {
      if (_dafny.areEqual((r).dtor_segs, _dafny.Seq.of())) {
        if ((r).dtor_wild) {
          let _0_dt__update__tmp_h0 = n;
          let _1_dt__update_hwild_h0 = Router.Option.create_Some(id);
          return Router.Node.create_Node((_0_dt__update__tmp_h0).dtor_leaf, _1_dt__update_hwild_h0, (_0_dt__update__tmp_h0).dtor_param, (_0_dt__update__tmp_h0).dtor_statics);
        } else {
          let _2_dt__update__tmp_h1 = n;
          let _3_dt__update_hleaf_h0 = Router.Option.create_Some(id);
          return Router.Node.create_Node(_3_dt__update_hleaf_h0, (_2_dt__update__tmp_h1).dtor_wild, (_2_dt__update__tmp_h1).dtor_param, (_2_dt__update__tmp_h1).dtor_statics);
        }
      } else {
        let _source0 = ((r).dtor_segs)[_dafny.ZERO];
        {
          if (_source0.is_Static) {
            let _4_s = (_source0).s;
            let _5_c = ((((n).dtor_statics).contains(_4_s)) ? (((n).dtor_statics).get(_4_s)) : (Router.__default.Empty));
            let _6_dt__update__tmp_h2 = n;
            let _7_dt__update_hstatics_h0 = ((n).dtor_statics).update(_4_s, Router.__default.Insert(_5_c, Router.__default.Tail(r), id));
            return Router.Node.create_Node((_6_dt__update__tmp_h2).dtor_leaf, (_6_dt__update__tmp_h2).dtor_wild, (_6_dt__update__tmp_h2).dtor_param, _7_dt__update_hstatics_h0);
          }
        }
        {
          let _8_c = ((((n).dtor_param).is_Some) ? (((n).dtor_param).dtor_value) : (Router.__default.Empty));
          let _9_dt__update__tmp_h3 = n;
          let _10_dt__update_hparam_h0 = Router.Option.create_Some(Router.__default.Insert(_8_c, Router.__default.Tail(r), id));
          return Router.Node.create_Node((_9_dt__update__tmp_h3).dtor_leaf, (_9_dt__update__tmp_h3).dtor_wild, _10_dt__update_hparam_h0, (_9_dt__update__tmp_h3).dtor_statics);
        }
      }
    };
    static OrElse(a, b) {
      if ((a).is_Some) {
        return a;
      } else {
        return b;
      }
    };
    static Push(s, cap, f) {
      let _source0 = f;
      {
        if (_source0.is_None) {
          return Router.Option.create_None();
        }
      }
      {
        let _0_x = (_source0).value;
        return Router.Option.create_Some(Router.Found.create_Found(Router.Route.create_Route(_dafny.Seq.Concat(_dafny.Seq.of(s), ((_0_x).dtor_route).dtor_segs), ((_0_x).dtor_route).dtor_wild), (_0_x).dtor_id, _dafny.Seq.Concat(cap, (_0_x).dtor_caps)));
      }
    };
    static Lookup(n, p) {
      if (_dafny.areEqual(p, _dafny.Seq.of())) {
        let _source0 = (n).dtor_leaf;
        {
          if (_source0.is_Some) {
            let _0_id = (_source0).value;
            return Router.Option.create_Some(Router.Found.create_Found(Router.Route.create_Route(_dafny.Seq.of(), false), _0_id, _dafny.Seq.of()));
          }
        }
        {
          return Router.Option.create_None();
        }
      } else {
        let _1_a = ((((n).dtor_statics).contains((p)[_dafny.ZERO])) ? (Router.__default.Push(Router.Seg.create_Static((p)[_dafny.ZERO]), _dafny.Seq.of(), Router.__default.Lookup(((n).dtor_statics).get((p)[_dafny.ZERO]), (p).slice(_dafny.ONE)))) : (Router.Option.create_None()));
        if ((_1_a).is_Some) {
          return _1_a;
        } else {
          let _2_b = (((!_dafny.areEqual((p)[_dafny.ZERO], _dafny.Seq.UnicodeFromString(""))) && (((n).dtor_param).is_Some)) ? (Router.__default.Push(Router.Seg.create_Param(), _dafny.Seq.of((p)[_dafny.ZERO]), Router.__default.Lookup(((n).dtor_param).dtor_value, (p).slice(_dafny.ONE)))) : (Router.Option.create_None()));
          if ((_2_b).is_Some) {
            return _2_b;
          } else {
            let _source1 = (n).dtor_wild;
            {
              if (_source1.is_Some) {
                let _3_id = (_source1).value;
                return Router.Option.create_Some(Router.Found.create_Found(Router.Route.create_Route(_dafny.Seq.of(), true), _3_id, _dafny.Seq.of(Router.__default.Join(p))));
              }
            }
            {
              return Router.Option.create_None();
            }
          }
        }
      }
    };
    static Build(es) {
      if (_dafny.areEqual(es, _dafny.Seq.of())) {
        return Router.Built.create_Ok(Router.__default.Empty);
      } else {
        let _source0 = Router.__default.Build((es).slice(_dafny.ONE));
        {
          if (_source0.is_Conflict) {
            let _0_i = (_source0).index;
            return Router.Built.create_Conflict((_0_i).plus(_dafny.ONE));
          }
        }
        {
          let _1_n = (_source0).root;
          if ((Router.__default.Get(_1_n, ((es)[_dafny.ZERO]).dtor_route)).is_Some) {
            return Router.Built.create_Conflict(_dafny.ZERO);
          } else {
            return Router.Built.create_Ok(Router.__default.Insert(_1_n, ((es)[_dafny.ZERO]).dtor_route, ((es)[_dafny.ZERO]).dtor_id));
          }
        }
      }
    };
    static Valid(r) {
      return _dafny.Quantifier(_dafny.IntegerRange(_dafny.ZERO, new BigNumber(((r).dtor_segs).length)), true, function (_forall_var_0) {
        let _0_i = _forall_var_0;
        return !((((_dafny.ZERO).isLessThanOrEqualTo(_0_i)) && ((_0_i).isLessThan(new BigNumber(((r).dtor_segs).length)))) && (_dafny.areEqual(((r).dtor_segs)[_0_i], Router.Seg.create_Static(_dafny.Seq.UnicodeFromString(""))))) || ((!((r).dtor_wild)) && ((_0_i).isEqualTo((new BigNumber(((r).dtor_segs).length)).minus(_dafny.ONE))));
      });
    };
    static Fresh(n) {
      let _0___accumulator = _dafny.Seq.of();
      TAIL_CALL_START: while (true) {
        if ((n).isEqualTo(_dafny.ZERO)) {
          return _dafny.Seq.Concat(_0___accumulator, _dafny.Seq.UnicodeFromString(""));
        } else {
          _0___accumulator = _dafny.Seq.Concat(_0___accumulator, _dafny.Seq.UnicodeFromString("x"));
          let _in0 = (n).minus(_dafny.ONE);
          n = _in0;
          continue TAIL_CALL_START;
        }
      }
    };
    static Witness(r, novel) {
      let _0___accumulator = _dafny.Seq.of();
      TAIL_CALL_START: while (true) {
        if (_dafny.areEqual((r).dtor_segs, _dafny.Seq.of())) {
          if ((r).dtor_wild) {
            return _dafny.Seq.Concat(_0___accumulator, _dafny.Seq.of(_dafny.Seq.UnicodeFromString(""), _dafny.Seq.UnicodeFromString("x")));
          } else {
            return _dafny.Seq.Concat(_0___accumulator, _dafny.Seq.of());
          }
        } else {
          _0___accumulator = _dafny.Seq.Concat(_0___accumulator, _dafny.Seq.of((((((r).dtor_segs)[_dafny.ZERO]).is_Static) ? ((((r).dtor_segs)[_dafny.ZERO]).dtor_s) : (novel))));
          let _in0 = Router.__default.Tail(r);
          let _in1 = novel;
          r = _in0;
          novel = _in1;
          continue TAIL_CALL_START;
        }
      }
    };
    static Longest(segs) {
      if (_dafny.areEqual(segs, _dafny.Seq.of())) {
        return _dafny.ZERO;
      } else {
        let _0_a = ((((segs)[_dafny.ZERO]).is_Static) ? (new BigNumber((((segs)[_dafny.ZERO]).dtor_s).length)) : (_dafny.ZERO));
        let _1_b = Router.__default.Longest((segs).slice(_dafny.ONE));
        if ((_1_b).isLessThan(_0_a)) {
          return _0_a;
        } else {
          return _1_b;
        }
      }
    };
    static LongestAll(es) {
      if (_dafny.areEqual(es, _dafny.Seq.of())) {
        return _dafny.ZERO;
      } else {
        let _0_a = Router.__default.Longest((((es)[_dafny.ZERO]).dtor_route).dtor_segs);
        let _1_b = Router.__default.LongestAll((es).slice(_dafny.ONE));
        if ((_1_b).isLessThan(_0_a)) {
          return _0_a;
        } else {
          return _1_b;
        }
      }
    };
    static Visits(n, p) {
      if (_dafny.areEqual(p, _dafny.Seq.of())) {
        return _dafny.ONE;
      } else {
        let _0_a = ((((n).dtor_statics).contains((p)[_dafny.ZERO])) ? (Router.__default.Visits(((n).dtor_statics).get((p)[_dafny.ZERO]), (p).slice(_dafny.ONE))) : (_dafny.ZERO));
        if ((((n).dtor_statics).contains((p)[_dafny.ZERO])) && ((Router.__default.Lookup(((n).dtor_statics).get((p)[_dafny.ZERO]), (p).slice(_dafny.ONE))).is_Some)) {
          return (_dafny.ONE).plus(_0_a);
        } else {
          return ((_dafny.ONE).plus(_0_a)).plus((((!_dafny.areEqual((p)[_dafny.ZERO], _dafny.Seq.UnicodeFromString(""))) && (((n).dtor_param).is_Some)) ? (Router.__default.Visits(((n).dtor_param).dtor_value, (p).slice(_dafny.ONE))) : (_dafny.ZERO)));
        }
      }
    };
    static get Empty() {
      return Router.Node.create_Node(Router.Option.create_None(), Router.Option.create_None(), Router.Option.create_None(), _dafny.Map.Empty.slice());
    };
  };

  $module.Option = class Option {
    constructor(tag) {
      this.$tag = tag;
    }
    static create_None() {
      let $dt = new Option(0);
      return $dt;
    }
    static create_Some(value) {
      let $dt = new Option(1);
      $dt.value = value;
      return $dt;
    }
    get is_None() { return this.$tag === 0; }
    get is_Some() { return this.$tag === 1; }
    get dtor_value() { return this.value; }
    toString() {
      if (this.$tag === 0) {
        return "Router.Option.None";
      } else if (this.$tag === 1) {
        return "Router.Option.Some" + "(" + _dafny.toString(this.value) + ")";
      } else  {
        return "<unexpected>";
      }
    }
    equals(other) {
      if (this === other) {
        return true;
      } else if (this.$tag === 0) {
        return other.$tag === 0;
      } else if (this.$tag === 1) {
        return other.$tag === 1 && _dafny.areEqual(this.value, other.value);
      } else  {
        return false; // unexpected
      }
    }
    static Default() {
      return Router.Option.create_None();
    }
    static Rtd() {
      return class {
        static get Default() {
          return Option.Default();
        }
      };
    }
  }

  $module.Seg = class Seg {
    constructor(tag) {
      this.$tag = tag;
    }
    static create_Static(s) {
      let $dt = new Seg(0);
      $dt.s = s;
      return $dt;
    }
    static create_Param() {
      let $dt = new Seg(1);
      return $dt;
    }
    get is_Static() { return this.$tag === 0; }
    get is_Param() { return this.$tag === 1; }
    get dtor_s() { return this.s; }
    toString() {
      if (this.$tag === 0) {
        return "Router.Seg.Static" + "(" + this.s.toVerbatimString(true) + ")";
      } else if (this.$tag === 1) {
        return "Router.Seg.Param";
      } else  {
        return "<unexpected>";
      }
    }
    equals(other) {
      if (this === other) {
        return true;
      } else if (this.$tag === 0) {
        return other.$tag === 0 && _dafny.areEqual(this.s, other.s);
      } else if (this.$tag === 1) {
        return other.$tag === 1;
      } else  {
        return false; // unexpected
      }
    }
    static Default() {
      return Router.Seg.create_Static(_dafny.Seq.UnicodeFromString(""));
    }
    static Rtd() {
      return class {
        static get Default() {
          return Seg.Default();
        }
      };
    }
  }

  $module.Route = class Route {
    constructor(tag) {
      this.$tag = tag;
    }
    static create_Route(segs, wild) {
      let $dt = new Route(0);
      $dt.segs = segs;
      $dt.wild = wild;
      return $dt;
    }
    get is_Route() { return this.$tag === 0; }
    get dtor_segs() { return this.segs; }
    get dtor_wild() { return this.wild; }
    toString() {
      if (this.$tag === 0) {
        return "Router.Route.Route" + "(" + _dafny.toString(this.segs) + ", " + _dafny.toString(this.wild) + ")";
      } else  {
        return "<unexpected>";
      }
    }
    equals(other) {
      if (this === other) {
        return true;
      } else if (this.$tag === 0) {
        return other.$tag === 0 && _dafny.areEqual(this.segs, other.segs) && this.wild === other.wild;
      } else  {
        return false; // unexpected
      }
    }
    static Default() {
      return Router.Route.create_Route(_dafny.Seq.of(), false);
    }
    static Rtd() {
      return class {
        static get Default() {
          return Route.Default();
        }
      };
    }
  }

  $module.Entry = class Entry {
    constructor(tag) {
      this.$tag = tag;
    }
    static create_Entry(route, id) {
      let $dt = new Entry(0);
      $dt.route = route;
      $dt.id = id;
      return $dt;
    }
    get is_Entry() { return this.$tag === 0; }
    get dtor_route() { return this.route; }
    get dtor_id() { return this.id; }
    toString() {
      if (this.$tag === 0) {
        return "Router.Entry.Entry" + "(" + _dafny.toString(this.route) + ", " + _dafny.toString(this.id) + ")";
      } else  {
        return "<unexpected>";
      }
    }
    equals(other) {
      if (this === other) {
        return true;
      } else if (this.$tag === 0) {
        return other.$tag === 0 && _dafny.areEqual(this.route, other.route) && _dafny.areEqual(this.id, other.id);
      } else  {
        return false; // unexpected
      }
    }
    static Default() {
      return Router.Entry.create_Entry(Router.Route.Default(), _dafny.ZERO);
    }
    static Rtd() {
      return class {
        static get Default() {
          return Entry.Default();
        }
      };
    }
  }

  $module.Found = class Found {
    constructor(tag) {
      this.$tag = tag;
    }
    static create_Found(route, id, caps) {
      let $dt = new Found(0);
      $dt.route = route;
      $dt.id = id;
      $dt.caps = caps;
      return $dt;
    }
    get is_Found() { return this.$tag === 0; }
    get dtor_route() { return this.route; }
    get dtor_id() { return this.id; }
    get dtor_caps() { return this.caps; }
    toString() {
      if (this.$tag === 0) {
        return "Router.Found.Found" + "(" + _dafny.toString(this.route) + ", " + _dafny.toString(this.id) + ", " + _dafny.toString(this.caps) + ")";
      } else  {
        return "<unexpected>";
      }
    }
    equals(other) {
      if (this === other) {
        return true;
      } else if (this.$tag === 0) {
        return other.$tag === 0 && _dafny.areEqual(this.route, other.route) && _dafny.areEqual(this.id, other.id) && _dafny.areEqual(this.caps, other.caps);
      } else  {
        return false; // unexpected
      }
    }
    static Default() {
      return Router.Found.create_Found(Router.Route.Default(), _dafny.ZERO, _dafny.Seq.of());
    }
    static Rtd() {
      return class {
        static get Default() {
          return Found.Default();
        }
      };
    }
  }

  $module.Node = class Node {
    constructor(tag) {
      this.$tag = tag;
    }
    static create_Node(leaf, wild, param, statics) {
      let $dt = new Node(0);
      $dt.leaf = leaf;
      $dt.wild = wild;
      $dt.param = param;
      $dt.statics = statics;
      return $dt;
    }
    get is_Node() { return this.$tag === 0; }
    get dtor_leaf() { return this.leaf; }
    get dtor_wild() { return this.wild; }
    get dtor_param() { return this.param; }
    get dtor_statics() { return this.statics; }
    toString() {
      if (this.$tag === 0) {
        return "Router.Node.Node" + "(" + _dafny.toString(this.leaf) + ", " + _dafny.toString(this.wild) + ", " + _dafny.toString(this.param) + ", " + _dafny.toString(this.statics) + ")";
      } else  {
        return "<unexpected>";
      }
    }
    equals(other) {
      if (this === other) {
        return true;
      } else if (this.$tag === 0) {
        return other.$tag === 0 && _dafny.areEqual(this.leaf, other.leaf) && _dafny.areEqual(this.wild, other.wild) && _dafny.areEqual(this.param, other.param) && _dafny.areEqual(this.statics, other.statics);
      } else  {
        return false; // unexpected
      }
    }
    static Default() {
      return Router.Node.create_Node(Router.Option.Default(), Router.Option.Default(), Router.Option.Default(), _dafny.Map.Empty);
    }
    static Rtd() {
      return class {
        static get Default() {
          return Node.Default();
        }
      };
    }
  }

  $module.Built = class Built {
    constructor(tag) {
      this.$tag = tag;
    }
    static create_Ok(root) {
      let $dt = new Built(0);
      $dt.root = root;
      return $dt;
    }
    static create_Conflict(index) {
      let $dt = new Built(1);
      $dt.index = index;
      return $dt;
    }
    get is_Ok() { return this.$tag === 0; }
    get is_Conflict() { return this.$tag === 1; }
    get dtor_root() { return this.root; }
    get dtor_index() { return this.index; }
    toString() {
      if (this.$tag === 0) {
        return "Router.Built.Ok" + "(" + _dafny.toString(this.root) + ")";
      } else if (this.$tag === 1) {
        return "Router.Built.Conflict" + "(" + _dafny.toString(this.index) + ")";
      } else  {
        return "<unexpected>";
      }
    }
    equals(other) {
      if (this === other) {
        return true;
      } else if (this.$tag === 0) {
        return other.$tag === 0 && _dafny.areEqual(this.root, other.root);
      } else if (this.$tag === 1) {
        return other.$tag === 1 && _dafny.areEqual(this.index, other.index);
      } else  {
        return false; // unexpected
      }
    }
    static Default() {
      return Router.Built.create_Ok(Router.Node.Default());
    }
    static Rtd() {
      return class {
        static get Default() {
          return Built.Default();
        }
      };
    }
  }
  return $module;
})(); // end of module Router
let Path = (function() {
  let $module = {};

  $module.__default = class __default {
    constructor () {
      this._tname = "Path._default";
    }
    _parentTraits() {
      return [];
    }
    static Literal(c) {
      return (((((new _dafny.CodePoint('a'.codePointAt(0))).isLessThanOrEqual(c)) && ((c).isLessThanOrEqual(new _dafny.CodePoint('z'.codePointAt(0))))) || (((new _dafny.CodePoint('A'.codePointAt(0))).isLessThanOrEqual(c)) && ((c).isLessThanOrEqual(new _dafny.CodePoint('Z'.codePointAt(0)))))) || (((new _dafny.CodePoint('0'.codePointAt(0))).isLessThanOrEqual(c)) && ((c).isLessThanOrEqual(new _dafny.CodePoint('9'.codePointAt(0)))))) || (_dafny.Seq.contains(_dafny.Seq.UnicodeFromString("-._~!$&'()+,;=:@|[]^*"), c));
    };
    static HexDigit(n) {
      return (_dafny.Seq.UnicodeFromString("0123456789ABCDEF"))[n];
    };
    static HexValue(c) {
      if (((new _dafny.CodePoint('0'.codePointAt(0))).isLessThanOrEqual(c)) && ((c).isLessThanOrEqual(new _dafny.CodePoint('9'.codePointAt(0))))) {
        return Router.Option.create_Some(new BigNumber((_dafny.UnicodeMinusChar(c, new _dafny.CodePoint('0'.codePointAt(0)))).value));
      } else if (((new _dafny.CodePoint('A'.codePointAt(0))).isLessThanOrEqual(c)) && ((c).isLessThanOrEqual(new _dafny.CodePoint('F'.codePointAt(0))))) {
        return Router.Option.create_Some((new BigNumber((_dafny.UnicodeMinusChar(c, new _dafny.CodePoint('A'.codePointAt(0)))).value)).plus(new BigNumber(10)));
      } else if (((new _dafny.CodePoint('a'.codePointAt(0))).isLessThanOrEqual(c)) && ((c).isLessThanOrEqual(new _dafny.CodePoint('f'.codePointAt(0))))) {
        return Router.Option.create_Some((new BigNumber((_dafny.UnicodeMinusChar(c, new _dafny.CodePoint('a'.codePointAt(0)))).value)).plus(new BigNumber(10)));
      } else {
        return Router.Option.create_None();
      }
    };
    static Decode(s) {
      if (_dafny.areEqual(s, _dafny.Seq.UnicodeFromString(""))) {
        return Router.Option.create_Some(_dafny.Seq.of());
      } else if (_dafny.areEqual((s)[_dafny.ZERO], new _dafny.CodePoint('%'.codePointAt(0)))) {
        if ((((new BigNumber((s).length)).isLessThan(new BigNumber(3))) || ((Path.__default.HexValue((s)[_dafny.ONE])).is_None)) || ((Path.__default.HexValue((s)[new BigNumber(2)])).is_None)) {
          return Router.Option.create_None();
        } else {
          let _0_b = (((Path.__default.HexValue((s)[_dafny.ONE])).dtor_value).multipliedBy(new BigNumber(16))).plus((Path.__default.HexValue((s)[new BigNumber(2)])).dtor_value);
          if ((((_0_b).isLessThan(new BigNumber(32))) || ((new BigNumber(256)).isLessThanOrEqualTo(_0_b))) || ((_0_b).isEqualTo(new BigNumber(127)))) {
            return Router.Option.create_None();
          } else {
            let _source0 = Path.__default.Decode((s).slice(new BigNumber(3)));
            {
              if (_source0.is_None) {
                return Router.Option.create_None();
              }
            }
            {
              let _1_rest = (_source0).value;
              return Router.Option.create_Some(_dafny.Seq.Concat(_dafny.Seq.of(_0_b), _1_rest));
            }
          }
        }
      } else if (!(Path.__default.Literal((s)[_dafny.ZERO]))) {
        return Router.Option.create_None();
      } else {
        let _source1 = Path.__default.Decode((s).slice(_dafny.ONE));
        {
          if (_source1.is_None) {
            return Router.Option.create_None();
          }
        }
        {
          let _2_rest = (_source1).value;
          return Router.Option.create_Some(_dafny.Seq.Concat(_dafny.Seq.of(new BigNumber(((s)[_dafny.ZERO]).value)), _2_rest));
        }
      }
    };
    static Encode(b) {
      let _0___accumulator = _dafny.Seq.of();
      TAIL_CALL_START: while (true) {
        if (_dafny.areEqual(b, _dafny.Seq.of())) {
          return _dafny.Seq.Concat(_0___accumulator, _dafny.Seq.UnicodeFromString(""));
        } else if ((((b)[_dafny.ZERO]).isLessThan(new BigNumber(128))) && (Path.__default.Literal(new _dafny.CodePoint(((b)[_dafny.ZERO]).toNumber())))) {
          _0___accumulator = _dafny.Seq.Concat(_0___accumulator, _dafny.Seq.of(new _dafny.CodePoint(((b)[_dafny.ZERO]).toNumber())));
          let _in0 = (b).slice(_dafny.ONE);
          b = _in0;
          continue TAIL_CALL_START;
        } else {
          _0___accumulator = _dafny.Seq.Concat(_0___accumulator, _dafny.Seq.of(new _dafny.CodePoint('%'.codePointAt(0)), Path.__default.HexDigit(_dafny.EuclideanDivision((b)[_dafny.ZERO], new BigNumber(16))), Path.__default.HexDigit(((b)[_dafny.ZERO]).mod(new BigNumber(16)))));
          let _in1 = (b).slice(_dafny.ONE);
          b = _in1;
          continue TAIL_CALL_START;
        }
      }
    };
    static Printable(b) {
      return _dafny.Quantifier((b).UniqueElements, true, function (_forall_var_0) {
        let _0_x = _forall_var_0;
        return !(_dafny.Seq.contains(b, _0_x)) || (((new BigNumber(32)).isLessThanOrEqualTo(_0_x)) && (!(_0_x).isEqualTo(new BigNumber(127))));
      });
    };
    static CanonSeg(s) {
      let _source0 = Path.__default.Decode(s);
      {
        if (_source0.is_None) {
          return Router.Option.create_None();
        }
      }
      {
        let _0_b = (_source0).value;
        let _1_c = Path.__default.Encode(_0_b);
        if ((_dafny.areEqual(_1_c, _dafny.Seq.UnicodeFromString("."))) || (_dafny.areEqual(_1_c, _dafny.Seq.UnicodeFromString("..")))) {
          return Router.Option.create_None();
        } else {
          return Router.Option.create_Some(_1_c);
        }
      }
    };
    static Canon(p) {
      if (_dafny.areEqual(p, _dafny.Seq.of())) {
        return Router.Option.create_Some(_dafny.Seq.of());
      } else if ((_dafny.areEqual((p)[_dafny.ZERO], _dafny.Seq.UnicodeFromString(""))) && ((_dafny.ONE).isLessThan(new BigNumber((p).length)))) {
        return Router.Option.create_None();
      } else {
        let _source0 = _dafny.Tuple.of(Path.__default.CanonSeg((p)[_dafny.ZERO]), Path.__default.Canon((p).slice(_dafny.ONE)));
        {
          let _00 = (_source0)[0];
          if (_00.is_Some) {
            let _0_s = (_00).value;
            let _10 = (_source0)[1];
            if (_10.is_Some) {
              let _1_rest = (_10).value;
              return Router.Option.create_Some(_dafny.Seq.Concat(_dafny.Seq.of(_0_s), _1_rest));
            }
          }
        }
        {
          return Router.Option.create_None();
        }
      }
    };
  };

  $module.Byte = class Byte {
    constructor () {
    }
    static get Default() {
      return _dafny.ZERO;
    }
    static _Is(__source) {
      let _0_n = (__source);
      if (_System.nat._Is(_0_n)) {
        return (_0_n).isLessThan(new BigNumber(256));
      }
      return false;
    }
  };
  return $module;
})(); // end of module Path
let Zones = (function() {
  let $module = {};

  $module.__default = class __default {
    constructor () {
      this._tname = "Zones._default";
    }
    _parentTraits() {
      return [];
    }
    static Overlap(a, b) {
      if ((_dafny.areEqual((a).dtor_segs, _dafny.Seq.of())) && (_dafny.areEqual((b).dtor_segs, _dafny.Seq.of()))) {
        return ((a).dtor_wild) === ((b).dtor_wild);
      } else if (_dafny.areEqual((a).dtor_segs, _dafny.Seq.of())) {
        return (a).dtor_wild;
      } else if (_dafny.areEqual((b).dtor_segs, _dafny.Seq.of())) {
        return (b).dtor_wild;
      } else {
        return (function () {
          let _source0 = _dafny.Tuple.of(((a).dtor_segs)[_dafny.ZERO], ((b).dtor_segs)[_dafny.ZERO]);
          {
            let _00 = (_source0)[0];
            if (_00.is_Static) {
              let _0_x = (_00).s;
              let _10 = (_source0)[1];
              if (_10.is_Static) {
                let _1_y = (_10).s;
                return _dafny.areEqual(_0_x, _1_y);
              }
            }
          }
          {
            let _01 = (_source0)[0];
            if (_01.is_Static) {
              let _2_x = (_01).s;
              let _11 = (_source0)[1];
              if (_11.is_Param) {
                return !_dafny.areEqual(_2_x, _dafny.Seq.UnicodeFromString(""));
              }
            }
          }
          {
            let _02 = (_source0)[0];
            if (_02.is_Param) {
              let _12 = (_source0)[1];
              if (_12.is_Static) {
                let _3_y = (_12).s;
                return !_dafny.areEqual(_3_y, _dafny.Seq.UnicodeFromString(""));
              }
            }
          }
          {
            let _03 = (_source0)[0];
            let _13 = (_source0)[1];
            return true;
          }
        }()) && (Zones.__default.Overlap(Router.__default.Tail(a), Router.__default.Tail(b)));
      }
    };
    static Common(a, b) {
      let _0___accumulator = _dafny.Seq.of();
      TAIL_CALL_START: while (true) {
        if ((_dafny.areEqual((a).dtor_segs, _dafny.Seq.of())) && (_dafny.areEqual((b).dtor_segs, _dafny.Seq.of()))) {
          if ((a).dtor_wild) {
            return _dafny.Seq.Concat(_0___accumulator, _dafny.Seq.of(_dafny.Seq.UnicodeFromString("x")));
          } else {
            return _dafny.Seq.Concat(_0___accumulator, _dafny.Seq.of());
          }
        } else if (_dafny.areEqual((a).dtor_segs, _dafny.Seq.of())) {
          return _dafny.Seq.Concat(_0___accumulator, Router.__default.Witness(b, _dafny.Seq.UnicodeFromString("x")));
        } else if (_dafny.areEqual((b).dtor_segs, _dafny.Seq.of())) {
          return _dafny.Seq.Concat(_0___accumulator, Router.__default.Witness(a, _dafny.Seq.UnicodeFromString("x")));
        } else {
          _0___accumulator = _dafny.Seq.Concat(_0___accumulator, _dafny.Seq.of((((((a).dtor_segs)[_dafny.ZERO]).is_Static) ? ((((a).dtor_segs)[_dafny.ZERO]).dtor_s) : ((((((b).dtor_segs)[_dafny.ZERO]).is_Static) ? ((((b).dtor_segs)[_dafny.ZERO]).dtor_s) : (_dafny.Seq.UnicodeFromString("x")))))));
          let _in0 = Router.__default.Tail(a);
          let _in1 = Router.__default.Tail(b);
          a = _in0;
          b = _in1;
          continue TAIL_CALL_START;
        }
      }
    };
    static Under(z, p) {
      return ((Router.__default.Match(Router.Route.create_Route((z).dtor_prefix, false), p)).is_Some) || ((Router.__default.Match(Router.Route.create_Route((z).dtor_prefix, true), p)).is_Some);
    };
    static Reaches(r, z) {
      return (Zones.__default.Overlap(r, Router.Route.create_Route((z).dtor_prefix, false))) || (Zones.__default.Overlap(r, Router.Route.create_Route((z).dtor_prefix, true)));
    };
    static Audit(es, guards, zones) {
      return _dafny.Quantifier(_dafny.IntegerRange(_dafny.ZERO, new BigNumber((es).length)), true, function (_forall_var_0) {
        let _0_i = _forall_var_0;
        return _dafny.Quantifier(_dafny.IntegerRange(_dafny.ZERO, new BigNumber((zones).length)), true, function (_forall_var_1) {
          let _1_j = _forall_var_1;
          return !(((((_dafny.ZERO).isLessThanOrEqualTo(_0_i)) && ((_0_i).isLessThan(new BigNumber((es).length)))) && (((_dafny.ZERO).isLessThanOrEqualTo(_1_j)) && ((_1_j).isLessThan(new BigNumber((zones).length))))) && (Zones.__default.Reaches(((es)[_0_i]).dtor_route, (zones)[_1_j]))) || ((((zones)[_1_j]).dtor_guards).IsSubsetOf((guards)[((es)[_0_i]).dtor_id]));
        });
      });
    };
  };

  $module.Zone = class Zone {
    constructor(tag) {
      this.$tag = tag;
    }
    static create_Zone(prefix, guards) {
      let $dt = new Zone(0);
      $dt.prefix = prefix;
      $dt.guards = guards;
      return $dt;
    }
    get is_Zone() { return this.$tag === 0; }
    get dtor_prefix() { return this.prefix; }
    get dtor_guards() { return this.guards; }
    toString() {
      if (this.$tag === 0) {
        return "Zones.Zone.Zone" + "(" + _dafny.toString(this.prefix) + ", " + _dafny.toString(this.guards) + ")";
      } else  {
        return "<unexpected>";
      }
    }
    equals(other) {
      if (this === other) {
        return true;
      } else if (this.$tag === 0) {
        return other.$tag === 0 && _dafny.areEqual(this.prefix, other.prefix) && _dafny.areEqual(this.guards, other.guards);
      } else  {
        return false; // unexpected
      }
    }
    static Default() {
      return Zones.Zone.create_Zone(_dafny.Seq.of(), _dafny.Set.Empty);
    }
    static Rtd() {
      return class {
        static get Default() {
          return Zone.Default();
        }
      };
    }
  }
  return $module;
})(); // end of module Zones
let Http = (function() {
  let $module = {};

  $module.__default = class __default {
    constructor () {
      this._tname = "Http._default";
    }
    _parentTraits() {
      return [];
    }
    static Find(t, m, p) {
      if ((t).contains(m)) {
        return Router.__default.Spec((t).get(m), p);
      } else {
        return Router.Option.create_None();
      }
    };
    static Serving(t, p) {
      return function () {
        let _coll0 = new _dafny.Set();
        for (const _compr_0 of (t).Keys.Elements) {
          let _0_m = _compr_0;
          if ((((t).contains(_0_m)) && (!_dafny.areEqual(_0_m, Http.__default.OPTIONS))) && ((Http.__default.Find(t, _0_m, p)).is_Some)) {
            _coll0.add(_0_m);
          }
        }
        return _coll0;
      }();
    };
    static Allow(t, p) {
      return ((Http.__default.Serving(t, p)).Union(_dafny.Set.fromElements(Http.__default.OPTIONS))).Union((((Http.__default.Serving(t, p)).contains(Http.__default.GET)) ? (_dafny.Set.fromElements(Http.__default.HEAD)) : (_dafny.Set.fromElements())));
    };
    static Dispatch(t, m, p) {
      let _0_found = Http.__default.Find(t, ((_dafny.areEqual(m, Http.__default.HEAD)) ? (Http.__default.GET) : (m)), p);
      if ((_0_found).is_Some) {
        return Http.Answer.create_Handle((_0_found).dtor_value);
      } else if ((Http.__default.Serving(t, p)).equals(_dafny.Set.fromElements())) {
        return Http.Answer.create_NotFound();
      } else if (_dafny.areEqual(m, Http.__default.OPTIONS)) {
        return Http.Answer.create_Describe(Http.__default.Allow(t, p));
      } else {
        return Http.Answer.create_NotAllowed(Http.__default.Allow(t, p));
      }
    };
    static AuditScopes(es, guards) {
      return _dafny.Quantifier(_dafny.IntegerRange(_dafny.ZERO, new BigNumber((es).length)), true, function (_forall_var_0) {
        let _0_i = _forall_var_0;
        return _dafny.Quantifier(_dafny.IntegerRange(_dafny.ZERO, new BigNumber((es).length)), true, function (_forall_var_1) {
          let _1_j = _forall_var_1;
          return !(((((_dafny.ZERO).isLessThanOrEqualTo(_0_i)) && ((_0_i).isLessThan(new BigNumber((es).length)))) && (((_dafny.ZERO).isLessThanOrEqualTo(_1_j)) && ((_1_j).isLessThan(new BigNumber((es).length))))) && (Zones.__default.Overlap(((es)[_0_i]).dtor_route, ((es)[_1_j]).dtor_route))) || ((Router.__default.Better(((es)[_1_j]).dtor_route, ((es)[_0_i]).dtor_route)) || (((guards)[((es)[_1_j]).dtor_id]).IsSubsetOf((guards)[((es)[_0_i]).dtor_id])));
        });
      });
    };
    static get GET() {
      return _dafny.Seq.UnicodeFromString("GET");
    };
    static get HEAD() {
      return _dafny.Seq.UnicodeFromString("HEAD");
    };
    static get OPTIONS() {
      return _dafny.Seq.UnicodeFromString("OPTIONS");
    };
  };

  $module.Table = class Table {
    constructor () {
    }
    static get Default() {
      return _dafny.Map.Empty;
    }
    static _Is(__source) {
      let _0_t = __source;
      return !(_0_t).contains(Http.__default.HEAD);
    }
  };

  $module.Answer = class Answer {
    constructor(tag) {
      this.$tag = tag;
    }
    static create_Handle(found) {
      let $dt = new Answer(0);
      $dt.found = found;
      return $dt;
    }
    static create_Describe(allow) {
      let $dt = new Answer(1);
      $dt.allow = allow;
      return $dt;
    }
    static create_NotAllowed(allow) {
      let $dt = new Answer(2);
      $dt.allow = allow;
      return $dt;
    }
    static create_NotFound() {
      let $dt = new Answer(3);
      return $dt;
    }
    get is_Handle() { return this.$tag === 0; }
    get is_Describe() { return this.$tag === 1; }
    get is_NotAllowed() { return this.$tag === 2; }
    get is_NotFound() { return this.$tag === 3; }
    get dtor_found() { return this.found; }
    get dtor_allow() { return this.allow; }
    toString() {
      if (this.$tag === 0) {
        return "Http.Answer.Handle" + "(" + _dafny.toString(this.found) + ")";
      } else if (this.$tag === 1) {
        return "Http.Answer.Describe" + "(" + _dafny.toString(this.allow) + ")";
      } else if (this.$tag === 2) {
        return "Http.Answer.NotAllowed" + "(" + _dafny.toString(this.allow) + ")";
      } else if (this.$tag === 3) {
        return "Http.Answer.NotFound";
      } else  {
        return "<unexpected>";
      }
    }
    equals(other) {
      if (this === other) {
        return true;
      } else if (this.$tag === 0) {
        return other.$tag === 0 && _dafny.areEqual(this.found, other.found);
      } else if (this.$tag === 1) {
        return other.$tag === 1 && _dafny.areEqual(this.allow, other.allow);
      } else if (this.$tag === 2) {
        return other.$tag === 2 && _dafny.areEqual(this.allow, other.allow);
      } else if (this.$tag === 3) {
        return other.$tag === 3;
      } else  {
        return false; // unexpected
      }
    }
    static Default() {
      return Http.Answer.create_Handle(Router.Found.Default());
    }
    static Rtd() {
      return class {
        static get Default() {
          return Answer.Default();
        }
      };
    }
  }
  return $module;
})(); // end of module Http
let _module = (function() {
  let $module = {};

  return $module;
})(); // end of module _module
module.exports = { _dafny, BigNumber, Router, Zones, Http, Path };
