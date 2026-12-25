import { type Base, type Context, describeSecurity, HttpError, reply, wrap } from "@soyts/core";
import * as v from "valibot";
import type { Database, Order, Tx, User } from "./db.ts";
import { hashPassword, type Tokens } from "./token.ts";

export function requireUserWith(db: Database, tokens: Tokens) {
  async function requireUser(c: { request: Request }) {
    const [scheme, token] = c.request.headers.get("authorization")?.split(" ") ?? [];
    const userId = scheme === "Bearer" && token ? await tokens.verify(token) : undefined;
    const user = userId ? await db.userById(userId) : undefined;
    if (!user) throw new HttpError(401, { headers: { "www-authenticate": "Bearer" } });
    return { user };
  }
  return describeSecurity(requireUser, {
    bearer: { type: "http", scheme: "bearer", description: "The token returned by POST /login" },
  });
}

export function requireAdmin(c: { user: User }) {
  if (c.user.role !== "admin") throw new HttpError(403);
}

export function loadOwnOrderFrom(db: Database) {
  return async function loadOwnOrder(c: { user: User; params: { id: string } }) {
    const order: Order | undefined = await db.order(c.params.id);
    // Someone else's order gets the same 404 as a missing one, so that the response doesn't reveal
    // that it exists.
    if (!order || order.userId !== c.user.id) throw new HttpError(404);
    return { order };
  };
}

export function transactionOn(db: Database) {
  return wrap<{ tx: Tx }>(async (_c, next) => {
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
}

/** `c` after sign-in. Route modules use it to declare what they need. */
export type SignedIn = Context<Base, [ReturnType<typeof requireUserWith>]>;

export const Credentials = v.object({ name: v.string(), password: v.string() });

export const Token = v.object({ token: v.string() });

export function loginWith(db: Database, tokens: Tokens) {
  return async (c: { body: v.InferOutput<typeof Credentials> }) => {
    const user = await db.userByName(c.body.name);
    if (!user || user.passwordHash !== (await hashPassword(c.body.password))) {
      throw new HttpError(401, { detail: "Wrong username or password" });
    }
    return reply(200, { token: await tokens.issue(user.id) });
  };
}
