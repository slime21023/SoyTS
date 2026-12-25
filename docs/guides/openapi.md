# Generate OpenAPI documents

SoyTS generates an OpenAPI 3.1 document from your routes during development and builds. Your app then serves the file like any other response, so the executable doesn't contain the generator.

## Describe your routes

The request comes from the schemas you already use for [validation](validation.md). Describe the responses by status code:

```ts
// app.ts
import { createApp, HttpError, reply, routes } from "@soyts/core";
import { swaggerUi } from "@soyts/swagger-ui";
import * as v from "valibot";

const { get, post } = routes();

const NewOrder = v.object({ item: v.string(), quantity: v.number() });
const Order = v.object({ id: v.string(), item: v.string(), quantity: v.number() });
const OutOfStock = v.pipe(v.object({ left: v.number() }), v.description("Not enough in stock"));

export function createMyApp({ docs }: { docs?: object }) {
  return createApp([
    post("/orders", { responses: { 201: Order, 409: OutOfStock } })
      .body(NewOrder)
      .handle((c) => {
        if (c.body.quantity > 10) throw new HttpError(409, { extensions: { left: 10 } });
        return reply(201, { id: crypto.randomUUID(), ...c.body });
      }),
    ...(docs
      ? [
          get("/openapi.json", { hidden: true }).handle(() => Response.json(docs)),
          get("/docs", { hidden: true }).handle(swaggerUi(docs)),
        ]
      : []),
  ]);
}
```

| You write | For 2xx | For 4xx and 5xx |
| --- | --- | --- |
| A string | A description, without a body | A description of a standard problem document |
| A schema | The JSON body, which is also [filtered](responses.md#send-only-declared-fields) | The `extensions` of the `HttpError` |

- The description of a schema becomes the description of the response.
- Validation errors and body errors, such as 422 and 413, are added for you. A `default` entry covers all other errors.
- For server-sent events, write `200: events({ … })`. OpenAPI 3.1 can't describe single events, so their schemas are in the `x-events` extension.
- `hidden: true` leaves a route out. Every other route is listed, including those that need permission.

## Describe sign-in

Tell the document which credentials a guard accepts:

```ts
const requireUser = describeSecurity(checkToken, {
  bearer: { type: "http", scheme: "bearer" },
});
```

Routes behind the guard are then listed as needing sign-in and get a 401 response. The value is an OpenAPI security scheme.

- With several schemes on one guard, any of them is enough. With several guards, each one must be satisfied.
- Don't describe a guard that also lets anonymous users through.
- OAuth scopes and roles aren't listed. Mention them in the description of the 403 response.

`describeSecurity` only affects the document. It returns the same guard and doesn't check requests.

## Generate the file

Create an entry that builds the app with stand-ins for its dependencies. It only reads the routes:

```ts
// openapi.ts
import { openapi } from "@soyts/core/openapi";
import { toJsonSchema } from "@valibot/to-json-schema";
import type * as v from "valibot";
import { createMyApp } from "./app.ts";

export default openapi(createMyApp({}), {
  info: { title: "My API", version: "1.0.0" },
  // Only Valibot needs this. Zod and ArkType convert their schemas themselves.
  convert: (schema, direction) =>
    toJsonSchema(schema as v.GenericSchema, { typeMode: direction, target: "draft-2020-12" }),
});
```

Then run:

```sh
soyts openapi src/openapi.ts
```

This writes `src/openapi.json`. Import it in `service.ts` and pass it to your app:

```ts
import docs from "./openapi.json" with { type: "json" };
```

- Commit `openapi.json`, because type checking needs it.
- In CI, run `soyts openapi src/openapi.ts --check` before the build. It fails if the file is out of date.
- `soyts dev` and `soyts build` update the file first if you add `--openapi src/openapi.ts`.
- Don't import `openapi.json` or `service.ts` from `openapi.ts`. The file doesn't exist the first time you generate it.
- The document describes the app as `openapi.ts` builds it. If configuration turns routes on or off, decide there which ones to list.

## Show the document in a browser

`swaggerUi(document)` returns a handler with a Swagger UI page, where you can sign in and try requests. The page is about 2 MB and loads nothing from other sites.

- Requests are real. They go to the site that serves the page unless the document has `servers`.
- The page can't complete the OAuth authorization code flow. For cookies, sign in on the same site first.
- If you set a `Content-Security-Policy`, allow the inline scripts of this page.

To keep the document private, put both routes in a group with a guard.

## Fix generation errors

Generation fails instead of leaving something out. The common causes are:

- **A wildcard route.** OpenAPI can't express `*name`. Add `hidden: true`.
- **A header that has its own place in OpenAPI.** Don't put `authorization`, `accept`, `content-type`, or `cookie` in `.headers`. Use `describeSecurity`, `responses`, a body method, or `.cookies`.
- **A schema that can't be converted.** With Valibot, files and actions such as `v.maxSize` need extra handling in `convert`. See [openapi.ts in the orders example](https://github.com/slime21023/SoyTS/blob/master/examples/orders/src/openapi.ts).

If two different schemas share a name, the second one gets a number, such as `Order_2`. This also happens when a schema has a different shape in requests and responses.

The result is a plain object. To add something, such as `servers`, spread it into a new one.
