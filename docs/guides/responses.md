# Return responses and errors

A handler returns a standard `Response`, or `reply()` if the route declares what it returns. To fail, throw an error.

```ts
// app.ts
import { createApp, HttpError, reply, routes } from "@soyts/core";
import * as v from "valibot";

const { get } = routes();
const users = new Map([["1", { id: "1", name: "Ann", passwordHash: "…" }]]);

const UserView = v.object({ id: v.string(), name: v.string() });

export const app = createApp([
  get("/users/:id", { responses: { 200: UserView, 404: "No such user" } }).handle((c) => {
    const user = users.get(c.params.id);
    if (!user) throw new HttpError(404);
    return reply(200, user); // passwordHash isn't sent
  }),
]);
```

## Fail with an error

Throw an `HttpError` from a step or a handler:

```ts
throw new HttpError(409, {
  detail: "The order is already cancelled",
  extensions: { currentStatus: "cancelled" },
});
```

The client gets a problem document in the `application/problem+json` format of [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457):

```json
{
  "currentStatus": "cancelled",
  "type": "about:blank",
  "title": "Conflict",
  "status": 409,
  "detail": "The order is already cancelled"
}
```

- `cause` goes to the log and never to the client.
- A `ValidationError` becomes a 422 with the reasons in `errors`.
- Any other error becomes a 500 without details.
- Errors with a 5xx status are logged. Errors with a 4xx status aren't, and neither are failures caused by a client that disconnected.

To redirect, throw an `HttpError` with the status 301, 302, 303, 307, or 308 and a `location` header:

```ts
throw new HttpError(302, { headers: { location: "/login" } });
```

## Send only declared fields

When `responses` has a schema for a 2xx status, the handler has to return `reply(status, data)`. The data is validated, and only the result is sent. In the first example, `passwordHash` never leaves the server.

| The handler | Result |
| --- | --- |
| Returns extra fields | They're removed |
| Leaves out a field, uses a wrong type, or uses a status that isn't declared | It doesn't compile. If it happens at runtime, the client gets a 500 |
| Returns a `Response` for a status with a schema | Same as above |
| Returns a `Response` for a status with only a description, such as a file, 204, or 304 | It's sent as it is |

To add headers, pass them as the third argument: `reply(201, order, { headers: { location } })`.

> [!WARNING]
> Your validation library decides whether extra fields are removed. An `object` in Valibot or Zod removes them, and a `looseObject` doesn't. ArkType keeps them unless you add `"+": "delete"`. Check what's sent with [`send`](testing.md#test-a-route).

These are never filtered:

- Routes without a 2xx schema
- The `extensions` of an `HttpError`
- A `Response` that a wrap creates

Filtering happens inside the wraps, so a transaction rolls back if the data doesn't match. Transforms in the schema apply, so return the data as it is before the transform.

## Response headers

Every response has `X-Request-ID` and `X-Content-Type-Options: nosniff`. If you set the second one yourself, your value is kept.
