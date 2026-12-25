# SoyTS

A backend framework for TypeScript. You write your app with plain functions and objects and assemble it in one place. Then compile it to a single executable with Bun, or run it on Node.js.

SoyTS is experimental. It isn't published to npm yet, and the API can change.

- **Assembly you can see.** There's no directory scanning, global state, or dependency injection container. Your code shows what depends on what.
- **Mistakes surface early.** If a step runs in the wrong order or needs data that no earlier step provides, your code doesn't compile.
- **Access control is audited.** If a route could bypass the guard on a path prefix, creating the app throws an error.
- **Tests stay small.** You can test a single route without signing in or starting a server.

## Get started

You need Bun, in the version listed in `.bun-version`. From the root of the repository, run:

```sh
bun install
bun run build
cd examples/basic
bun run dev        # http://localhost:3000
```

## Write an app

A service has three files.

`app.ts` declares the routes and assembles them. It doesn't depend on a platform:

```ts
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
import { run } from "@soyts/adapter-bun";
import { notesService } from "./service.ts";

await run(notesService);
```

## Learn more

The documentation is moving to English one topic at a time. Pages marked (zh) are still in Chinese.

| To learn about | Read |
|---|---|
| How the parts fit together and how a request flows | [Architecture](docs/architecture.md) (zh) |
| Routes, validation, guards, uploads, SSE, WebSocket, and testing | [Routes and steps](docs/api.md) (zh) |
| Scheduled jobs | [Run scheduled jobs](docs/guides/scheduled-jobs.md) |
| Configuration, startup, observability, OpenAPI, and the rules for each package | [Packages](docs/packages.md) (zh) |
| Containers, shutdown, and proxies | [Deployment](docs/deployment.md) (zh) |
| Cloudflare Workers, a secondary platform | [Workers](docs/workers.md) (zh) |
| Goals and tradeoffs | [Goals](GOAL.md) (zh) |

| Example | What it shows |
|---|---|
| [examples/basic](examples/basic) | The smallest complete service, also built as a container image |
| [examples/orders](examples/orders) | Sign-in, permissions, transactions, OpenAPI, and traces |
| [examples/chat](examples/chat) | A WebSocket chat room |

## Work on SoyTS

```sh
bun run ci         # format, dependency rules, build, types, and tests
```

The `adapter-node` tests need Node.js 24. Before you change documentation or comments, read [Write documentation and comments](docs/contributing/documentation.md).
