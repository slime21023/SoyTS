# Wrap requests

A wrap runs code before and after the steps and handler that follow it. Use one for transactions, timing, or turning domain errors into HTTP errors.

```ts
// transaction.ts
import { createApp, routes, wrap } from "@soyts/core";

interface Tx {
  insert(item: string): Promise<void>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
}
interface Database {
  begin(): Promise<Tx>;
}

const transactionOn = (db: Database) =>
  wrap<{ tx: Tx }>(async (_c, next) => {
    const tx = await db.begin();
    try {
      const response = await next({ tx });
      await tx.commit();
      return response;
    } catch (error) {
      await tx.rollback();
      throw error;
    }
  });

const { post } = routes();

export const createMyApp = (db: Database) =>
  createApp([
    post("/items")
      .wrap(transactionOn(db))
      .handle(async (c) => {
        await c.tx.insert("book");
        return new Response(null, { status: 201 });
      }),
  ]);
```

- The type parameter says what the wrap adds to `c`. Pass it to `next`, which you can call once.
- To read data from earlier steps, add a second type parameter: `wrap<void, Base & { user: User }>`.
- `next()` throws when a later step or the handler throws. Use `try` and `catch` if you need to see failures, including a 401 or 404.
- To get the status an error will have, call `toProblemResponse(error)`.
- If you turn an error into a 5xx response, the original error is still logged.

## Use transactions safely

Two situations commit or write data when you might not expect it.

**The handler returns a 4xx response.** That isn't an error, so the wrap in this guide commits. Throw an `HttpError` to signal failure.

**The request times out.** `next()` throws and the transaction rolls back, but the handler keeps running. Its later writes must not reach the database. That depends on your driver:

- postgres.js and Kysely throw an error if you use a transaction that has ended.
- `pg`, and Drizzle on top of it, don't. The connection is already back in the pool, so a late write takes effect right away, or ends up in another request's transaction. After a failure, close the connection with `client.release(true)`, or call `c.signal.throwIfAborted()` before each write.
