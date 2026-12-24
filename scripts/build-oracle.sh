#!/bin/sh
# 把規格翻譯成 JavaScript，讓差異測試直接和證明過的內容比對。改了規格後要重跑。
set -e
cd "$(dirname "$0")/../packages/core"
tmp=$(mktemp -d)
"${DAFNY:-dafny}" translate js --include-runtime spec/Path.dfy -o "$tmp/oracle"
{ cat "$tmp/oracle.js"; echo 'module.exports = { _dafny, BigNumber, Router, Zones, Http, Path };'; } > test/router/oracle/generated.cjs
rm -r "$tmp"
