# Accept forms and files

Use `.form` for HTML forms, webhooks, and file uploads that fit in memory. Use `.stream` for large files.

```ts
// app.ts
import { createApp, routes } from "@soyts/core";
import * as v from "valibot";

const { post, put } = routes();
const files = new Map<string, Uint8Array>();

const Avatar = v.object({
  title: v.string(),
  file: v.pipe(v.file(), v.mimeType(["image/png", "image/jpeg"]), v.maxSize(5_000_000)),
});

export const app = createApp([
  post("/avatar", { maxBodyBytes: 6_000_000 })
    .form(Avatar)
    .handle(async (c) => {
      files.set(crypto.randomUUID(), await c.form.file.bytes());
      return new Response(null, { status: 204 });
    }),
  put("/files/:id", { maxBodyBytes: 2 ** 30, timeoutMs: 600_000 })
    .stream("application/pdf", "image/*")
    .handle(async (c) => {
      let size = 0;
      for await (const chunk of c.stream) size += chunk.byteLength;
      return Response.json({ size });
    }),
]);
```

## Read a form

`.form(schema)` accepts both form formats:

- `application/x-www-form-urlencoded` is the default for HTML forms. OAuth 2.0 token endpoints and many webhooks also use it. It can't carry files.
- `multipart/form-data` can carry files.

Text fields are strings, and repeated names become arrays. See [Handle strings and repeated names](validation.md#handle-strings-and-repeated-names).

| Status | Reason |
| --- | --- |
| 400 | The body is malformed |
| 413 | The body is larger than `maxBodyBytes` |
| 415 | The content type isn't a form |
| 422 | The fields don't match the schema |

A route can read its body once, so it can declare only one of `.body`, `.form`, and `.stream`.

If a webhook signs the raw body, check the signature in a guard before `.form`. Read the body there with `await c.request.clone().text()`.

> [!WARNING]
> If you sign users in with cookies, protect form routes against cross-site requests. See [Prevent cross-site request forgery](guards.md#prevent-cross-site-request-forgery).

## Receive a file

A file field is a standard `File`.

- The default limit for the whole body is 1 MiB. Raise `maxBodyBytes` to accept larger files, and leave some room above the size of the file.
- The whole body stays in memory. One upload can take several times the size of the file, multiplied by the number of uploads at the same time.
- The time to receive the body counts toward `timeoutMs`, which is 30 seconds by default. Raise it for slow connections.
- If the upload requires sign-in, put the guard before `.form`. The body isn't read if the guard rejects the request.
- A file field that was left empty counts as missing, so use `v.optional`. Workers [behaves differently](workers.md#differences-from-containers).
- For several files, accept one file or an array: `v.union([v.file(), v.array(v.file())])`.

> [!WARNING]
> The client chooses `file.name` and `file.type`, so don't trust them. Generate your own names for storage, and check the contents if the format matters.

## Stream a large file

With `.stream`, the client sends the file itself as the body. List the content types you accept. `image/*` and `*/*` work too, and other types get a 415.

The body arrives unread in `c.stream`, so you can process it piece by piece or pass it on to storage without keeping it in memory. Put other data in the path or the query string.

Reading fails if the client disconnects or the body is larger than `maxBodyBytes`. Clean up a partly written file yourself.
