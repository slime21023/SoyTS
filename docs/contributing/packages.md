# Packages

Code gets its own package only if it depends on a different platform, or if different people install it.

| Package | Contents | APIs it may use | Dependencies |
| --- | --- | --- | --- |
| `@soyts/core` | Routing, assembly, lifecycle, and the framework's interfaces | Web | `croner` |
| `@soyts/adapter-bun` | Runs an app on Bun | Web, Bun | `core` |
| `@soyts/adapter-node` | Runs an app on Node.js | Web, Node.js | `core`, `ws` |
| `@soyts/adapter-workers` | Runs an app on Cloudflare Workers, a secondary platform | Web, Workers | `core` |
| `@soyts/otel` | Records traces and metrics with OpenTelemetry | Web | `core`, `@opentelemetry/api` |
| `@soyts/swagger-ui` | A page that shows an OpenAPI document | Web | None. Swagger UI is embedded |
| `@soyts/cli` | The `soyts` command | Bun | None |
| `@soyts/conformance` | Tests that every adapter has to pass. Not published | Web, Node.js | `core` |

- `core` doesn't know about adapters or the CLI, and adapters don't depend on each other. If adapters share code that uses only Web APIs, it goes into `core`.
- The CLI is a development tool and never ends up in an app's executable.
- Features such as configuration, logging, and scheduling start in `core`. If they need a separate import, use a subpath export instead of a new package.
- Other environments that follow WinterTC can call `App.fetch` without an adapter. Then there's no client address, shutdown signal, or WebSocket.

Two packages may follow later: `create-soyts`, to create a project with one command, and `@soyts/testing`, if the test helpers outgrow `core`.

## What belongs in core

A feature belongs in `core` if all three are true:

- The framework needs it to work.
- People really do replace the implementation.
- Web APIs are enough to express it.

Interfaces for databases, caches, and queues belong to each app.

## Directories in core

Each directory may import only from itself and the ones above it in this table:

| Directory | Contents |
| --- | --- |
| `router/` | Path matching, normalization, and the audit. Imports nothing from outside |
| `request/` | Running steps, errors, limits, and request IDs |
| `steps/` | Built-in steps: validation, `cors`, `requestLog`, and `wrap` |
| `responses/` | `reply`, server-sent events, and WebSocket |
| `app/` | Declaring routes, assembly, handling requests, and proxies |
| `service/` | Startup, shutdown, and jobs |

The four files in the root are the public entry points: `index.ts` for apps, `host.ts` for adapters, `openapi.ts`, and `testing.ts`.

## Checks

| Command | What it checks |
| --- | --- |
| `bun run check` | Formatting, the dependency rules in `scripts/check-boundaries.ts`, and the links in the documentation |
| `bun run typecheck` | Types, including the complete examples in the documentation. `core` is compiled without platform types, so using `Bun` or `process` fails |
| `bun run test` | Tests. The router is compared with its Dafny specification. Set `RUNS` for more random cases |
| `bun run ci` | All of these and the build |
| `sh scripts/verify-spec.sh` | The specification itself. It needs Dafny 4.11 |

If you change the specification, run `sh scripts/build-oracle.sh` to regenerate the expected results for the tests. See the [router's README](https://github.com/slime21023/SoyTS/blob/master/packages/core/src/router/README.md).

To preview the documentation, run `bun run dev` in `docs/`. In a TypeScript block, start with a comment that names the file, such as `// app.ts`, to have it type-checked. Files on the same page can import each other.
