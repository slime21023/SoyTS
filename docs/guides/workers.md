# Run on Cloudflare Workers

Workers is a secondary platform. SoyTS keeps running there, but it doesn't get features of its own. Bun and Node.js are the primary platforms.

Use `createFetch` from `@soyts/adapter-workers` in place of `run`. Your `app.ts` and `service.ts` stay the same, and you don't need `nodejs_compat`:

```ts
import { env } from "cloudflare:workers";
import { createFetch } from "@soyts/adapter-workers";
import { myService } from "./service.ts";

const { app } = await myService({ env, logger: console });

export default { fetch: createFetch(app) };
```

The basic example has a complete [main.workers.ts](https://github.com/slime21023/SoyTS/blob/master/examples/basic/src/main.workers.ts) and [wrangler.jsonc](https://github.com/slime21023/SoyTS/blob/master/examples/basic/wrangler.jsonc). To run it:

```sh
cd examples/basic
bun run dev:workers       # run locally
bunx wrangler deploy      # deploy to your account
```

## Differences from containers

- **Parts don't start or stop.** Use the platform's bindings, or connect during a request.
- The `port`, `hostname`, and all timeouts for startup and shutdown have no effect.
- Memory can disappear at any time, and two requests might not see the same data.
- An empty file field in a form is an empty string, not missing. For an optional file, use `v.optional(v.union([v.file(), v.literal("")]))`.
- `wrangler dev` reads the rest of the request body after your handler returns. If you return `c.request.body` as the response, the connection breaks. This doesn't happen in `workerd` itself.

## Run jobs on Workers

The platform starts jobs with the cron triggers in `wrangler.jsonc`. In your `scheduled` function, find the job with the same `cron` and call its `run`, as the basic example does.

- Write the trigger exactly like the `cron` of the job.
- Times are always in UTC. `timezone` has no effect.
- For days of the week, use names such as `MON`. In numbers, Sunday is 1 on Workers but 0 in SoyTS.
- To turn jobs off, empty `triggers.crons`. If you only set `RUN_JOBS=false` in the example, the trigger still fires and fails because it finds no job.

## Use WebSocket on Workers

[`socket` routes](websocket.md) work, with two differences:

- `c.socket.send` doesn't wait for the client, because the platform doesn't say how much is still unsent. If you send a lot, have the client confirm what it received.
- The platform can't pause a client. If unread messages exceed four times `maxMessageBytes`, the connection closes with the code 1008.

Connections can't reach each other. For something like a chat room, send everyone in a room to the same Durable Object, which contains an app of its own:

```ts
// Durable Object: all connections of a room meet here.
export class Room {
  readonly #fetch = createFetch(createApp([socket("/rooms/:id").handle((c) => { /* … */ })]));
  fetch(request: Request) {
    return this.#fetch(request);
  }
}

// Worker: check who it is, then pass the request on.
get("/rooms/:id", { hidden: true }).use(requireUser).handle((c) => {
  const headers = new Headers(c.request.headers);
  headers.set("x-user-id", c.user.id);
  return env.ROOMS.getByName(c.params.id).fetch(new Request(c.request, { headers }));
});
```

- Always overwrite the header with the user's identity. Otherwise, clients can fake it.
- Restrict the format of `:id`, because every new name creates a Durable Object.
- A deployment cuts connections without the code 1001. Reconnect in your frontend.
- A Durable Object with open connections stays in memory, and you pay for it. SoyTS doesn't use WebSocket hibernation, because it would discard running handlers.
- After a client disconnects, cleanup in `finally` has up to 30 seconds.
