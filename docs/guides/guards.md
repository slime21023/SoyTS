# Protect routes

A guard is a function that runs before the handler. It returns data for the steps that follow, or throws an error to reject the request.

```ts
// app.ts
import { type Base, type Context, createApp, HttpError, routes } from "@soyts/core";

interface User {
  id: string;
  role: "user" | "admin";
}
interface Sessions {
  userOf(token: string): Promise<User | undefined>;
}

const { get, group } = routes();

function requireUserWith(sessions: Sessions) {
  return async function requireUser(c: { request: Request }) {
    const [scheme, token] = c.request.headers.get("authorization")?.split(" ") ?? [];
    const user = scheme === "Bearer" && token ? await sessions.userOf(token) : undefined;
    if (!user) throw new HttpError(401, { headers: { "www-authenticate": "Bearer" } });
    return { user };
  };
}

function requireAdmin(c: { user: User }) {
  if (c.user.role !== "admin") throw new HttpError(403);
}

// Routes that read c.user are declared with the guard that provides it.
type SignedIn = Context<Base, [ReturnType<typeof requireUserWith>]>;
const account = [routes<SignedIn>().get("/").handle((c) => Response.json(c.user.id))];

export function createMyApp(sessions: Sessions) {
  const requireUser = requireUserWith(sessions);
  return createApp([
    group("/account", [requireUser], account),
    group("/admin", [requireUser, requireAdmin], [
      get("/stats").handle(() => Response.json({ users: 3 })),
    ]),
    get("/admin/login", { bypasses: ["/admin"] }).handle(() => new Response("Sign in")),
  ]);
}
```

## Write a guard

- Return an object to add its fields to `c`. Return nothing to let the request through.
- Throw an `HttpError` to reject the request. Returning a `Response` doesn't compile.
- Declare what the guard needs in the type of its parameter, as `requireAdmin` does with `user`. Your code doesn't compile if no earlier step provides it.
- To read what a group's guard provides, declare the routes with `routes<…>()`, as `account` does. See [Split routes into modules](routes.md#split-routes-into-modules).
- In the steps of a `group`, use a named function with a typed parameter. TypeScript can't infer the type of an inline function there. On a route, `.use((c) => …)` works.

A guard decides whether a request may proceed. If a rule depends on data that the handler changes, check it again inside the transaction. Another request can change the data after the guard has read it.

## Protect a prefix

A guard in a `group` protects the whole prefix, not only the routes you list in it. If a route elsewhere can answer a path under the prefix without the same guards, `createApp` throws a `GuardBypassError`.

If a route is meant to be public, such as a sign-in page, declare it outside the group and add `bypasses`, as `/admin/login` does.

Two things to know about this check:

- It compares functions by identity. Calling `requireUserWith(sessions)` twice creates two different guards, so call it once and share the result.
- It looks only at guards. Don't use a `wrap` for access control.

## Prevent cross-site request forgery

If you sign users in with cookies, another website can make a browser send a form to your app with the user's cookies. This affects:

- Routes with `.form`
- `POST` routes without a body
- Routes where `.stream` accepts `text/plain` or `*/*`

Routes with `.body` accept only JSON, so the browser asks for permission first with a preflight request. Routes that use the `Authorization` header or check a webhook signature aren't affected.

Do both of these:

1. Set `SameSite=Lax` or `SameSite=Strict` on the session cookie.
2. Reject requests from other sites in a guard:

```ts
function rejectCrossSite(c: { request: Request }) {
  if (c.request.headers.get("sec-fetch-site") === "cross-site") throw new HttpError(403);
}
```

The guard alone isn't enough, because browsers send `Sec-Fetch-Site` only over HTTPS and to localhost, and old browsers don't send it at all. It also lets other subdomains of your site through, as `same-site`. If you don't trust them, reject that value too.

## Test access control

Send requests to the complete app with `app.fetch`. A test with `send` skips the steps of the outer groups, so it can't show that a route is protected. See [Test your app](testing.md).
