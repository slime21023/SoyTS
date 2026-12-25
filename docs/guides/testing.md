# Test your app

You can test most of an app without starting a server. Pick the smallest thing that shows what you want to know:

| To test | Use |
| --- | --- |
| A handler or guard | Call the function |
| A wrap | Call `.around(c, next)` |
| One route, including validation and errors | `send(route, …)` |
| One WebSocket route | `connect(route, …)` |
| Access control | `app.fetch(request)` on the complete app |

## Test a route

`send` runs a single route with its validation, steps, limits, and error handling. You don't have to sign in, because you provide what the outer groups would add:

```ts
// orders.test.ts
import { expect, test } from "bun:test";
import { type Base, reply, routes } from "@soyts/core";
import { send } from "@soyts/core/testing";
import * as v from "valibot";

const NewOrder = v.object({ item: v.pipe(v.string(), v.minLength(1)) });
const Order = v.object({ item: v.string(), owner: v.string() });

const { post } = routes<Base & { user: { id: string } }>();
const create = post("/", { responses: { 201: Order } })
  .body(NewOrder)
  .handle((c) => reply(201, { ...c.body, owner: c.user.id }));

test("creates an order for the signed-in user", async () => {
  const response = await send(create, { given: { user: { id: "u1" } }, body: { item: "book" } });
  expect(response.status).toBe(201);
  expect(await response.json()).toEqual({ item: "book", owner: "u1" });
});

test("rejects an order without an item", async () => {
  const response = await send(create, { given: { user: { id: "u1" } }, body: { item: "" } });
  expect(response.status).toBe(422);
});
```

- `given` is the data from outer groups, and `params` holds path parameters. Leaving out one that's needed doesn't compile.
- `body` is sent as JSON. `FormData`, `URLSearchParams`, and `Blob` are sent as they are, so you can test forms and uploads.
- The cause of a 5xx goes to the `logger` option, which is `console` by default.

If you call a handler that uses `reply()` directly, you get `{ status, data, headers }` before filtering. Use `send` to see what the client gets.

## Test a WebSocket route

`connect` takes the same arguments as `send`, without a body:

```ts
const client = await connect(room, { given: { user }, params: { id: "7" } });
client.send("hi");
expect(await client.receive()).toBe("hi");
client.close();
```

If the route rejects the connection, `connect` throws an error whose `cause` is the `Response`.

## Test access control

`send` and `connect` don't run the steps of outer groups, so they can't show that a route is protected. Send a request without credentials to the complete app:

```ts
const response = await app.fetch(new Request("http://localhost/orders"));
expect(response.status).toBe(401);
```

To test configuration and startup, see [Test a service](services.md#test-a-service). To test jobs, see [Test a job](scheduled-jobs.md#test-a-job).
