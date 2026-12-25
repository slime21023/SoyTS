# Configure and start a service

A service is a plain object with everything `run` needs: the app, the port, the parts to start and stop, and the jobs. Create it in a function in `service.ts`:

```ts
// service.ts
import { createApp, type DefineService, type Lifecycle, routes, validate } from "@soyts/core";
import * as v from "valibot";

const Config = v.object({
  PORT: v.pipe(v.optional(v.string(), "3000"), v.transform(Number), v.integer()),
  DATABASE_URL: v.string(),
});

// Stands in for the client of the database you choose.
function createDatabase(url: string): Lifecycle & { ping(): Promise<string> } {
  return {
    ping: async () => `connected to ${new URL(url).host}`,
    async start(signal) {
      signal.throwIfAborted(); // Open connections here.
    },
    async stop() {
      // Close connections here.
    },
  };
}

const { get } = routes();

export const myService = (async ({ env, logger }) => {
  const config = await validate(Config, env);
  const db = createDatabase(config.DATABASE_URL);
  return {
    app: createApp([get("/db").handle(async () => new Response(await db.ping()))], { logger }),
    port: config.PORT,
    parts: [db],
  };
}) satisfies DefineService;
```

Then pick a platform in `main.ts`:

```ts
// main.ts
import { run } from "@soyts/adapter-bun";
import { createJsonLogger } from "@soyts/core";
import { myService } from "./service.ts";

await run(myService, { logger: createJsonLogger() });
```

For Node.js, import `run` from `@soyts/adapter-node`.

## Read configuration

The framework doesn't read environment variables itself. Your function gets them as `env`, and `validate` checks them once at startup. If a value is missing or invalid, the process exits with code 1, and the log names the field but not its value.

`soyts dev` reads `.env` files. A compiled executable doesn't, so set real environment variables in production.

## Start and stop parts

A part is an object with an optional `start` and `stop`, such as a database pool. SoyTS has no database support of its own. Use the client you like, and wrap it in a part.

- Only create objects in the service function. Open connections in `start`.
- Parts start in the order of the array, and then the HTTP server and the jobs start. Shutdown runs in reverse.
- If a part fails to start, the ones that have already started are stopped, and the process exits with code 1.
- Startup may take 30 seconds. Change this with `startTimeoutMs`. The time your service function takes doesn't count.
- Both methods get a `signal` that aborts when time runs out.

If a part isn't essential, such as one that sends telemetry, don't let it hold up shutdown. Wrap it in `bestEffortStop(part, { name, logger })`. It waits up to 3 seconds and logs a warning if stopping fails.

## Shut down

On `SIGINT` or `SIGTERM`, the service stops accepting connections, lets running requests and jobs finish, and then stops the parts.

1. After three quarters of `shutdownTimeoutMs` (6 of 8 seconds by default), connections that are still open are cut, a warning is logged, and `c.signal` aborts.
2. All parts share the same deadline. If the first ones use it up, `stop` is still called on the rest, but nothing waits for them.
3. The process exits with code 0 if everything stopped in time, and with code 1 otherwise. A second signal ends it at once.

For the settings that matter in containers, see [Shut down without dropping requests](deployment.md#shut-down-without-dropping-requests).

## Test a service

Call the function with your own `env`, and send requests to `app.fetch`. You don't need to start anything:

```ts
const service = await myService({
  env: { DATABASE_URL: "postgres://localhost/test" },
  logger: console,
});
const response = await service.app.fetch(new Request("http://localhost/db"));
```
