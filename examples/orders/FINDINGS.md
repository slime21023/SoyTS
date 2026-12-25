# What the orders service showed about the API

The findings are in order of impact. The first and third have been fixed in `core`. The others didn't change `core`. The code in the first one predates chained route declarations.

## 1. Calling a factory in the steps failed to compile with a separate handler (fixed)

```ts
orders.post("/", [body(NewOrder), transaction], createOrder); // fails
orders.post("/", [newOrder, transaction], createOrder);       // works (const newOrder = body(NewOrder))
orders.post("/", [body(NewOrder), transaction], (c) => createOrder(c)); // works
```

Writing the handler as a separate function is common, and the error, `No overload matches this call`, didn't explain the problem. Adding `NoInfer` to the handler's parameter didn't help. The workaround was to store the step in a constant first.

The cause was that TypeScript had to infer the whole array of steps at once. With chained declarations, it infers one step at a time, so `post("/").body(NewOrder).wrap(transaction).handle(createOrder)` compiles.

## 2. Data read by a guard can be out of date in the transaction

`[loadOwnOrder, transaction]` reads the order before the transaction starts, so two cancellations at the same time both pass the check. This example checks again on commit.

Another way is `[transaction, loadOwnOrder]`, where the guard reads through `c.tx`. But `GET` routes have no `tx`, so the guard would need two versions. The guide to guards now says to check such rules again inside the transaction.

## 3. A stuck stop kept startAll from ever returning after a failed start (fixed)

This was a bug in `core`, not a problem with the API. A property test confirmed it. Cleanup now has a time limit of 8 seconds by default.

## 4. A public route under a protected prefix goes outside the group

`/admin/login` can't be declared in `group("/admin", …)`. It needs its full path outside the group and `bypasses`. As a result, the routes of the admin area are in two places.

## 5. Splitting routes into files means declaring the type of c

`type SignedIn = Context<Base, [ReturnType<typeof requireUserWith>]>` is written once and shared, which was easier to accept than expected.

## What caused no problems

- **Repeating guards:** only `loadOwnOrder` appears on two routes, so a `with()` helper isn't needed.
- **Creating a guard once:** sharing one `requireUser` was enough. The example has no overlapping prefixes and never hit an audit error.
- **Transactions and 4xx responses:** the example always throws to signal failure, so nothing was committed by mistake. This still depends on people remembering the rule.
