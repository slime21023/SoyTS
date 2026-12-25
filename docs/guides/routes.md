# Declare routes

A route is a method, a path, and a handler. Declaring one only creates data. It takes effect when you pass it to `createApp`.

```ts
// app.ts
import { createApp, routes } from "@soyts/core";

const { get, post, group } = routes();

const books = new Map([["1", { id: "1", title: "Dune" }]]);

const bookRoutes = {
  list: get("/").handle(() => Response.json([...books.values()])),
  show: get("/:id").handle((c) => Response.json(books.get(c.params.id) ?? null)),
  clear: post("/clear").handle(() => {
    books.clear();
    return new Response(null, { status: 204 });
  }),
};

export const app = createApp([
  get("/health").handle(() => new Response("ok")),
  group("/books", [], bookRoutes),
]);
```

`routes()` returns `get`, `post`, `put`, `patch`, `delete`, `on(method)` for other methods, `socket` for [WebSocket](websocket.md), and `group`.

> [!WARNING]
> A route that you declare but don't pass to `createApp` doesn't exist, and nothing warns you about it.

## Read the request

The handler receives one argument, `c`:

| Field | Contents |
| --- | --- |
| `c.request` | The standard `Request` |
| `c.params` | Path parameters as strings |
| `c.signal` | Aborts when the client disconnects or the time limit passes. Pass it to `fetch` and database queries |
| `c.route` | The matching pattern, such as `/books/:id`. Use it for statistics instead of the path |
| `c.requestId` | The ID that's also sent as `X-Request-ID` |
| `c.clientAddress` | The address of the client. Behind a proxy, set up [`behindProxy`](deployment.md#run-behind-a-proxy) first |

Steps add more fields. Validation adds the parsed input, and guards add what they learn, such as `c.user`.

## Add steps

A step runs before the handler. Chain steps in the order they should run:

```ts
post("/orders").use(requireUser).body(NewOrder).wrap(transaction).handle(createOrder);
```

- `.use` runs a [guard](guards.md), which lets the request through or rejects it.
- `.body`, `.query`, and similar methods [validate input](validation.md).
- `.wrap` runs code [before and after](wraps.md) everything that follows.

Each step can only read what earlier steps provide. If the order is wrong or a step is missing, your code doesn't compile. It also doesn't compile if you forget `.handle`.

Every call returns a new object, so you can share an unfinished declaration:

```ts
const signedIn = get("/orders").use(requireUser);

const list = signedIn.handle(listOrders);
```

## Group routes

`group(prefix, steps, items)` declares steps that every route under a prefix goes through. The steps of the outer group run first.

- `items` is an array or an object with named routes. With an object, a test can pick out a single route.
- The steps also run for a 404 or 405 under the prefix, and for automatic `OPTIONS` responses.
- `group("/", …)` covers the whole site. Use it for steps such as request logging.
- You can declare each prefix once.

If another route can answer a path under the prefix without the group's guards, `createApp` throws an error. See [Protect a prefix](guards.md#protect-a-prefix).

## Split routes into modules

When a route needs data that an outer group provides, say so with a type parameter:

```ts
// reports.ts
import { type Base, type Context, HttpError, routes } from "@soyts/core";

export async function requireUser(c: { request: Request }) {
  const id = c.request.headers.get("x-demo-user");
  if (id === null) throw new HttpError(401);
  return { user: { id } };
}

export type SignedIn = Context<Base, [typeof requireUser]>;

const { get } = routes<SignedIn>();

export const reports = [get("/mine").handle((c) => Response.json(c.user.id))];
```

Your code doesn't compile if you put these routes in a group that doesn't provide `c.user`.

## How paths match

- `:name` matches one segment that isn't empty. `*name` goes last and matches one or more segments.
- At each segment, a fixed name wins over `:name`, and `:name` wins over `*name`. If a choice leads nowhere, the next one is tried. The order of declaration doesn't matter.
- Two routes with the same shape, such as `/users/:id` and `/users/:name`, throw a `RouteConflictError` when you create the app.
- `/a` and `/a/` are different paths.
- Paths are normalized before matching, so `/%61dmin` is the same as `/admin`. An empty segment (`//a`), a broken escape, or a control character returns 400.
- Parameters are decoded after matching, so a parameter can contain `/` from `%2F`. Check it before you use it in a file path.
- `GET` routes also answer `HEAD`. You can't declare `HEAD` yourself.

## Set limits

The request body can be up to 1 MiB, and the steps and handler have 30 seconds to respond. Past these limits, the client gets a 413 or a 503. Change them for the whole app with the options of `createApp`, or for one route:

```ts
post("/reports", { maxBodyBytes: 5_000_000, timeoutMs: 60_000 })
```

A timeout aborts `c.signal`, but it can't stop code that ignores the signal. Once the response starts, the time limit no longer applies.
