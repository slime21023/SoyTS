# Allow other origins

If your frontend runs on a different origin than your API, browsers don't let it read the responses. Add `cors` as the first step of a group to allow it:

```ts
// app.ts
import { cors, createApp, requestLog, routes } from "@soyts/core";

const { get, group } = routes();

export const app = createApp([
  group("/", [cors({ origins: ["https://app.example.com"] }), requestLog()], [
    get("/health").handle(() => new Response("ok")),
  ]),
]);
```

An origin is the protocol, host, and port. Write it in lowercase, without a path or a default port. `cors` throws an error if an origin is invalid.

To let the browser send cookies, set `credentials: true`. You don't need it for the `Authorization` header, and you can't combine it with `origins: "*"`.

## Where to put it

Put `cors` before every other step:

- Browsers send preflight requests without credentials, so a guard in front of `cors` would reject them. `createApp` throws an error if you do this.
- A wrap in front of `cors` can produce a response without CORS headers, such as the 503 after a timeout.

`cors` answers preflight requests itself with a 204, even for paths that don't exist. They don't appear in the request log or in traces.

`createApp` also throws an error if `cors` is on a single route or if a path goes through two of them. A route outside the group that uses `bypasses` doesn't get CORS headers.

If a handler sets `Access-Control-Allow-Origin` itself, its value is kept.

## What it doesn't do

CORS controls who can read a response. It doesn't block the request, so a website that isn't on your list can still trigger one. If you sign users in with cookies, also [prevent cross-site request forgery](guards.md#prevent-cross-site-request-forgery).
