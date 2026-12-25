#!/bin/sh
# Translates the specification to JavaScript, so that the differential tests compare with what was
# proven. Run it again after you change the specification.
set -e
cd "$(dirname "$0")/../packages/core"
tmp=$(mktemp -d)
"${DAFNY:-dafny}" translate js --include-runtime spec/Path.dfy -o "$tmp/oracle"
{ cat "$tmp/oracle.js"; echo 'module.exports = { _dafny, BigNumber, Router, Zones, Http, Path };'; } > test/router/oracle/generated.cjs
rm -r "$tmp"
