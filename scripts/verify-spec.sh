#!/bin/sh
# 驗證 core 的 Dafny 規格，並確認測試用的標準答案和規格一致。需要 Dafny 4.11。
set -e
cd "$(dirname "$0")/.."
for spec in Router Zones Http Path; do
  "${DAFNY:-dafny}" verify "packages/core/spec/$spec.dfy"
done
sh scripts/build-oracle.sh
git diff --exit-code -- packages/core/test/router/oracle/generated.cjs
