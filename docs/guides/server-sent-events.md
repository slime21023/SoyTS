# Stream events

Use server-sent events (SSE) to push updates to a browser over HTTP. Declare the events with `events`, and return its `respond()`.

```ts
// app.ts
import { createApp, events, routes } from "@soyts/core";
import * as v from "valibot";

const { get } = routes();

const Progress = events({
  progress: v.object({ percent: v.number() }),
  done: v.object({}),
});

export const app = createApp([
  get("/progress", { responses: { 200: Progress } }).handle((c) =>
    Progress.respond(c, async function* () {
      for (let percent = 0; percent <= 100 && !c.signal.aborted; percent += 10) {
        yield { event: "progress", data: { percent } };
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      yield { event: "done", data: {} };
    }),
  ),
]);
```

Each event is validated against its schema, and the validated result is sent. An event name or data with the wrong type doesn't compile.

If messages go both ways, use [WebSocket](websocket.md) instead.

## Stop when the client leaves

`c.signal` aborts when the client disconnects or the service starts to shut down. Use it wherever you wait for data. A source that ignores it keeps running.

If the client reads slowly, your source slows down with it, and data doesn't pile up in memory.

## End the stream

When the stream ends, the browser's `EventSource` connects again. To finish for good, send an event that means "done", and call `close()` in the browser when it arrives.

## Resume after a disconnect

Give your events an `id`. When the browser connects again, it sends the last one in the `Last-Event-ID` header. Read it with `.headers`, and continue from there. The client controls this value, so don't trust it.

## Handle errors

Once the stream starts, the status can't change. Do checks that return a 401 or 404 in a guard, which runs first.

An error in the source cuts the connection and is logged with the request ID and path. A client that disconnects isn't logged.

An outer wrap finishes when the stream starts, so a transaction doesn't cover the code in your source.

## Before you deploy

- `EventSource` can't send an `Authorization` header. If you use bearer tokens, read the stream with `fetch` in the browser.
- When no event is sent for 15 seconds, a comment line goes out so that proxies don't cut the connection. Change the interval with `events(schemas, { heartbeatMs })`.

## Send your own stream

You can also return `new Response(stream)`. If such a stream fails, Bun only prints the error to stderr, and on Workers it appears only in the platform's logs. To have it in your `logger`, catch the error in the source, log it, and throw it again. On Node.js, the adapter logs it.
