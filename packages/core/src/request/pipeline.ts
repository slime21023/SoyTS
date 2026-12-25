import { until } from "./limits.ts";

type Awaitable<T> = T | Promise<T>;

/**
 * Decides whether a request may proceed. It returns data to add to `c`, returns nothing to let the
 * request through, or throws to reject it.
 */
// biome-ignore lint/suspicious/noConfusingVoidType: void allows guards that return nothing
export type Guard<C> = (c: C) => Awaitable<object | undefined | void>;

/** Takes an argument only if the wrap adds data. */
export type Next<Add> = (add: Add) => Promise<Response>;

/** Runs code before and after the steps and handler that follow. Create one with `wrap()`. */
// biome-ignore lint/suspicious/noConfusingVoidType: void allows wraps that add nothing
export interface Wrap<Needs, Add extends object | void = void> {
  around(c: Needs, next: Next<Add>): Awaitable<Response>;
}

export type AnyStep = Guard<never> | Wrap<never, never>;

/** Fields of `c` that belong to the framework. Steps can't replace them. */
export const reserved = [
  "request",
  "params",
  "signal",
  "route",
  "requestId",
  "clientAddress",
] as const;
export type Reserved = (typeof reserved)[number];

/**
 * Adds data to `c`, which has to be a plain object. A guard that returns a Response, an Error, or
 * something else probably meant to reject the request, so it must not count as letting it through.
 */
function merge(c: object, added: unknown, from: string): void {
  if (added === undefined) return;
  const prototype =
    typeof added === "object" && added !== null ? Object.getPrototypeOf(added) : undefined;
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError(
      `${from} can add only a plain object. To reject a request, throw an HttpError`,
    );
  }
  for (const key of reserved) {
    if (key in (added as object)) throw new TypeError(`${from} can't replace c.${key}`);
  }
  // A result of JSON.parse can have a __proto__ of its own, which would replace the prototype of
  // `c`.
  if (Object.hasOwn(added as object, "__proto__")) {
    throw new TypeError(`${from} can't add __proto__`);
  }
  Object.assign(c, added);
}

export interface Chain {
  steps: readonly AnyStep[];
  handler: (c: never) => Awaitable<Response>;
  /** Runs before the first guard or handler. Here, outer wraps can see the error it throws. */
  precheck: () => void;
  /** Aborts when the time limit passes. The next() of every wrap throws its reason. */
  deadline: AbortSignal;
  /**
   * The last error that next() threw. If a wrap turns it into a response, createApp can still log
   * it.
   */
  failure?: { error: unknown };
}

/** Runs the steps in order. Errors pass through unchanged for a wrap or createApp to handle. */
export async function run(chain: Chain, c: object, index = 0, checked = false): Promise<Response> {
  const { steps, handler, precheck, deadline } = chain;
  for (let i = index; i < steps.length; i++) {
    deadline.throwIfAborted();
    const step = steps[i] as Guard<object> | Wrap<object, object>;
    if (typeof step !== "function") {
      let entered = false;
      const next = (add?: object) => {
        if (entered) return Promise.reject(new Error("next() can be called only once"));
        entered = true;
        merge(c, add, "next()");
        return until(() => run(chain, c, i + 1, checked), deadline).catch((error) => {
          chain.failure = { error };
          throw error;
        });
      };
      return await step.around(c, next);
    }
    if (!checked) {
      precheck();
      checked = true;
    }
    merge(c, await step(c), step.name || "guard");
  }
  if (!checked) precheck();
  deadline.throwIfAborted();
  return await (handler as (c: object) => Awaitable<Response>)(c);
}
