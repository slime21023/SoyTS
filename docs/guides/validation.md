# Validate requests

Declare a schema for each part of the request you read. The handler gets the parsed result, and a request that doesn't match gets a 422 before the handler runs.

```ts
// app.ts
import { createApp, routes } from "@soyts/core";
import * as v from "valibot";

const { get, post } = routes();

const NewOrder = v.object({
  item: v.pipe(v.string(), v.minLength(1)),
  quantity: v.pipe(v.number(), v.integer(), v.minValue(1)),
});
const Paging = v.object({
  page: v.pipe(v.optional(v.string(), "1"), v.transform(Number), v.integer(), v.minValue(1)),
});
const OrderId = v.object({ id: v.pipe(v.string(), v.uuid()) });

export const app = createApp([
  post("/orders")
    .body(NewOrder)
    .handle((c) => Response.json({ ordered: c.body.quantity }, { status: 201 })),
  get("/orders")
    .query(Paging)
    .handle((c) => Response.json({ page: c.query.page })),
  get("/orders/:id")
    .pathParams(OrderId)
    .handle((c) => Response.json({ id: c.pathParams.id })),
]);
```

You can use any validation library that supports [Standard Schema](https://standardschema.dev), such as Valibot, Zod, or ArkType. The examples in this documentation use Valibot.

| Method | Reads | Result |
| --- | --- | --- |
| `.body(schema)` | A JSON body | `c.body` |
| `.form(schema)` | A [form](forms-and-uploads.md) | `c.form` |
| `.query(schema)` | The query string | `c.query` |
| `.pathParams(schema)` | Path parameters. `c.params` keeps the original strings | `c.pathParams` |
| `.headers(schema)` | Request headers | `c.headers` |
| `.cookies(schema)` | Cookies | `c.cookies` |

The schemas also appear in your [OpenAPI document](openapi.md).

## Handle strings and repeated names

Everything except a JSON body arrives as strings, so convert numbers in the schema, as `Paging` does.

In a query string or form, a name that appears more than once becomes an array. A name that appears once doesn't. If a field can repeat, accept both:

```ts
const Filter = v.object({ tag: v.union([v.string(), v.array(v.string())]) });
```

## Read headers and cookies

```ts
const Tenant = v.object({ "x-tenant-id": v.pipe(v.string(), v.uuid()) });
const Preferences = v.object({ theme: v.optional(v.picklist(["light", "dark"]), "light") });

get("/dashboard")
  .headers(Tenant)
  .cookies(Preferences)
  .handle((c) => show(c.headers["x-tenant-id"], c.cookies.theme));
```

- Write header names in lowercase. Uppercase names don't compile.
- Use a plain `object` schema, not a strict one. Browsers and proxies add headers of their own, and other services on your domain can set cookies.
- A repeated header is joined with commas. For a repeated cookie, the first one counts.
- Cookie values are URL-decoded. A value that can't be decoded stays as it is.

> [!WARNING]
> Validating the format of a credential doesn't sign anyone in. Check the `Authorization` header or a session cookie in a [guard](guards.md).

## Validate other data

Use `validate` for data that doesn't come from the request, such as configuration:

```ts
const config = await validate(ConfigSchema, env);
```

It throws a `ValidationError`. The message lists only the names of the fields, because values can be secret. The reasons are in `error.issues`.

Inside a request, an uncaught `ValidationError` becomes a 422. That's wrong for data the client didn't send, such as the response of another service. Catch the error there, and throw one that describes the real problem.
