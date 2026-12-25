#!/bin/sh
# Verifies the Dafny specification of core, and checks that the expected results for the tests match
# it. Needs Dafny 4.11.
set -e
cd "$(dirname "$0")/.."
for spec in Router Zones Http Path; do
  "${DAFNY:-dafny}" verify "packages/core/spec/$spec.dfy"
done
sh scripts/build-oracle.sh
git diff --exit-code -- packages/core/test/router/oracle/generated.cjs
