# Router

Matches routes, normalizes paths, and audits guards. Nothing in this directory imports from outside it, which `scripts/check-boundaries.ts` checks. It's used by assembly and request handling in `app/`, and by the `send` test helper.

## How the implementation maps to the specification

| Specification in `packages/core/spec/` | Implementation |
| --- | --- |
| `Router.dfy` | `pattern.ts`, `trie.ts`, `matcher.ts` |
| `Path.dfy` | `path.ts` |
| `Zones.dfy` | The route audit in `audit.ts` (`audit`) |
| `Http.dfy` | `dispatch.ts`, and the check for overlapping groups in `audit.ts` (`auditScopes`) |

The proofs cover the model, not the TypeScript. The differential tests in `test/router/` keep the two in line.

## Make a change

- **If the behavior stays the same,** run `bun test`. The results have to match the existing expected results.
- **If the behavior changes,** change the specification first and verify it with `sh scripts/verify-spec.sh`. Then regenerate `test/router/oracle/generated.cjs` with `sh scripts/build-oracle.sh`, and commit it with the specification.

To run more random cases, use `RUNS=20000 bun test test/router`.
