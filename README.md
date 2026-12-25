# SoyTS

A backend framework for TypeScript. You write your app with plain functions and objects and assemble it in one place. Then compile it to a single executable with Bun, or run it on Node.js.

SoyTS is experimental. It isn't published to npm yet, and the API can change.

- **Assembly you can see.** There's no directory scanning, global state, or dependency injection container. Your code shows what depends on what.
- **Mistakes surface early.** If a step runs in the wrong order or needs data that no earlier step provides, your code doesn't compile.
- **Access control is audited.** If a route could bypass the guard on a path prefix, creating the app throws an error.
- **Tests stay small.** You can test a single route without signing in or starting a server.

## Get started

<!-- #region run -->

You need Bun, in the version listed in `.bun-version`. From the root of the repository, run:

```sh
bun install
bun run build
cd examples/basic
bun run dev        # http://localhost:3000
```

<!-- #endregion run -->

## Write an app

<!-- #region write -->

A service has three files.

`app.ts` declares the routes and assembles them. It doesn't depend on a platform:

```ts
// app.ts
import { createApp, HttpError, type Logger, requestLog, routes } from "@soyts/core";
import * as v from "valibot";

const { get, group, post } = routes();
const NewNote = v.object({ text: v.pipe(v.string(), v.minLength(1)) });

export function createNotesApp({ notes, logger }: { notes: Map<string, string>; logger: Logger }) {
  const noteRoutes = [
    post("/")
      .body(NewNote)
      .handle((c) => {
        const id = crypto.randomUUID();
        notes.set(id, c.body.text);
        return Response.json({ id }, { status: 201 });
      }),
    get("/:id").handle((c) => {
      const text = notes.get(c.params.id);
      if (text === undefined) throw new HttpError(404);
      return Response.json({ text });
    }),
  ];
  // Every request under group("/") is logged.
  return createApp([group("/", [requestLog({ logger })], [group("/notes", [], noteRoutes)])], {
    logger,
  });
}
```

`service.ts` reads the configuration and creates what the app needs:

```ts
// service.ts
import { type DefineService, validate } from "@soyts/core";
import * as v from "valibot";
import { createNotesApp } from "./app.ts";

const Config = v.object({ PORT: v.pipe(v.optional(v.string(), "3000"), v.transform(Number)) });

export const notesService = (async ({ env, logger }) => {
  const config = await validate(Config, env);
  return { app: createNotesApp({ notes: new Map(), logger }), port: config.PORT };
}) satisfies DefineService;
```

`main.ts` picks a platform and starts the service. To run on Node.js, import `run` from `@soyts/adapter-node` instead. The other files stay the same:

```ts
// main.ts
import { run } from "@soyts/adapter-bun";
import { notesService } from "./service.ts";

await run(notesService);
```

<!-- #endregion write -->

## Learn more

| To | Read |
|---|---|
| Handle requests | [Routes](docs/guides/routes.md), [validation](docs/guides/validation.md), [forms and files](docs/guides/forms-and-uploads.md), [guards](docs/guides/guards.md), [wraps](docs/guides/wraps.md), [responses and errors](docs/guides/responses.md), [CORS](docs/guides/cors.md) |
| Send live updates | [Server-sent events](docs/guides/server-sent-events.md), [WebSocket](docs/guides/websocket.md) |
| Build a service | [Configuration and startup](docs/guides/services.md), [scheduled jobs](docs/guides/scheduled-jobs.md), [OpenAPI](docs/guides/openapi.md), [testing](docs/guides/testing.md), [the CLI](docs/guides/cli.md) |
| Run in production | [Containers and proxies](docs/guides/deployment.md), [logs and traces](docs/guides/observability.md), [Cloudflare Workers](docs/guides/workers.md), a secondary platform |
| Understand the design | [Architecture](docs/architecture.md), [goals](GOAL.md) |

To browse the documentation as a website, run `bun run dev` in `docs/`.

| Example | What it shows |
|---|---|
| [examples/basic](examples/basic) | The smallest complete service, also built as a container image |
| [examples/orders](examples/orders) | Sign-in, permissions, transactions, OpenAPI, and traces |
| [examples/chat](examples/chat) | A WebSocket chat room |

## Work on SoyTS

```sh
bun run ci         # format, dependency rules, links, build, types, and tests
```

The `adapter-node` tests need Node.js 24. For the structure of the repository, see [Packages](docs/contributing/packages.md).
