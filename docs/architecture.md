# Architecture

A SoyTS service has three layers: your app, `core`, and an adapter. `core` doesn't know about any adapter, so changing the platform only changes `main.ts`.

```mermaid
flowchart TB
  subgraph app["Your app"]
    main["main.ts<br/>picks an adapter and starts"] --> service["service.ts<br/>reads configuration, creates parts"] --> appts["app.ts<br/>declares and assembles routes"]
  end
  subgraph core["@soyts/core: standard Web APIs only"]
    declare["Declare and assemble<br/>routes, group, createApp"] --> router["Router<br/>matches paths, audits guards"]
    request["Handle requests<br/>steps, validation, responses, errors"] --> router
    lifecycle["Start and stop<br/>parts, HTTP server, jobs"]
  end
  adapter["adapter-bun or adapter-node<br/>connects to the platform"]
  main -->|run| adapter
  service -->|Service| core
  appts -->|createApp| core
  adapter --> core
```

An arrow means "uses". The adapter for Workers, a [secondary platform](guides/workers.md), has no `run` and connects to your app directly.

## Concepts

| Concept | What it is |
| --- | --- |
| Route | A method, a path, and a handler. It's only data until you pass it to `createApp` |
| Step | Work that happens before the handler. A guard decides who gets in, a wrap runs code before and after, and validation checks input |
| Group | The steps that everything under a path prefix goes through |
| Service | A plain object with the app, the port, the parts to start and stop, and the jobs |
| Adapter | The package that provides `run` for a platform |

## How a request flows

```mermaid
flowchart TB
  a["1. The adapter creates a standard Request"] --> b["2. The router picks the route.<br/>If there's none, the group's steps still run before the 404 or 405"]
  b --> c["3. The steps run in order,<br/>outer groups first"]
  c --> d["4. The handler runs"]
  d --> e["5. The response is filtered by its schema"]
  e --> f["6. The request ID and security headers are added,<br/>and the adapter sends the response"]
  c & d & e -->|throws an error| x["The error becomes problem+json.<br/>A 5xx is logged"]
  x --> f
```

Steps and handlers reject a request by throwing an error. The error format and the log entry are handled in one place, so handlers don't deal with either.

## How a service starts and stops

1. `run` calls the function in `service.ts` to get the service. Invalid configuration fails here.
2. The parts start in order, and then the HTTP server and the jobs. If one fails, the parts that have started are stopped, and the process exits with code 1.
3. On `SIGINT` or `SIGTERM`, running requests and jobs finish first. Then the parts stop in reverse order.

For the details, see [Configure and start a service](guides/services.md).

## Why assembly is explicit

Everything your app depends on is passed in as an argument, and everything is put together in `app.ts` and `service.ts`. This costs a few more lines than conventions or a container would. In return, you can follow any dependency with your editor, replace it with a fake in a test, and compile the app into one executable, because nothing is looked up at runtime.

## Why guards are audited

Middleware usually protects the routes it's attached to. A route declared somewhere else can answer the same paths without protection, and nobody notices.

In SoyTS, a guard on a group is a promise about the prefix. When you create the app, the router works out which routes can answer paths under it, and throws an error if one lacks a guard. You have to mark exceptions with `bypasses`.

The rules for matching, path normalization, this audit, and the choice between 404 and 405 have a formal specification in Dafny. The implementation in TypeScript isn't proven. It's compared with the specification in tests. The order in which guards and wraps run is covered by ordinary tests only.
