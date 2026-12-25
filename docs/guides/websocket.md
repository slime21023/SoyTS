# Use WebSocket

Declare a WebSocket route with `socket`. It works on Bun, Node.js, and Workers. If only the server sends data, [server-sent events](server-sent-events.md) are simpler, and browsers reconnect to them by themselves.

```ts
// app.ts
import { createApp, routes, validate } from "@soyts/core";
import * as v from "valibot";

const { socket } = routes();
const ChatInput = v.pipe(v.string(), v.parseJson(), v.object({ text: v.string() }));

export const app = createApp([
  socket("/echo", { origins: ["https://app.example.com"], maxMessageBytes: 65_536 }).handle(
    async (c) => {
      for await (const message of c.socket) {
        const { text } = await validate(ChatInput, message);
        await c.socket.send(JSON.stringify({ received: text }));
      }
    },
  ),
]);
```

- Text messages are strings, and binary messages are `Uint8Array`.
- The loop ends when the client disconnects or the service shuts down. `c.signal` also aborts then, so use it when you wait for anything else.
- When the handler returns, the connection closes.
- Put cleanup in a `finally` block around the loop.
- What you send isn't filtered. Send the result of `validate` if the data has fields that must stay private.

## Send at the client's pace

`await c.socket.send(…)` waits until there's room to send more. If you don't wait and more than 16 MiB piles up, the connection is cut. On Workers, `send` [doesn't wait](workers.md#use-websocket-on-workers).

## Control who connects

Steps run before the connection opens. If a guard throws, the client gets a normal 401 or 403.

- By default, only pages from the same host can connect. List other websites in `origins`.
- `origins` doesn't replace sign-in. Clients other than browsers can leave out or fake the `Origin` header, so check identity in a guard.
- A browser can't send an `Authorization` header with a WebSocket. Use a cookie, or have the client first request a short-lived ticket that works once and send it in the query string.
- Access is checked only when the client connects. To take it away later, close the connection.

A `socket` route has no `.wrap`. A wrap in an outer group sees only the handshake, with the status 101.

## Know why a connection closed

| Code | Reason |
| --- | --- |
| 1000 | The handler finished |
| 1001 | The service is shutting down |
| 1008 | The handler threw a `ValidationError` or an `HttpError` with a 4xx status. This isn't logged. On Workers, it can also mean that messages arrived too fast |
| 1009 | A message was larger than `maxMessageBytes`, which is 1 MiB by default |
| 1011 | The handler threw another error, which is logged |

Browsers don't reconnect a WebSocket by themselves, so do that in your frontend.

## Broadcast to other connections

Keep the connections yourself, and send to each of them. The [chat example](https://github.com/slime21023/SoyTS/tree/master/examples/chat) shows how.

Connections live in the memory of one process. With several replicas, pass messages between them through a service such as Redis. On Workers, use a [Durable Object](workers.md#use-websocket-on-workers).

## Limits

- A path can't have both a `get` and a `socket` route.
- Compression isn't supported.
- If the client asks for subprotocols, the first one is accepted without a check.
