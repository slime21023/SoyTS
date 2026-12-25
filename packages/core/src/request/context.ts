import type { AnyStep, Guard, Reserved, Wrap } from "./pipeline.ts";

/** What every step and handler can read. */
export interface Base {
  request: Request;
  params: object;
  /**
   * Aborts when the client disconnects or the time limit passes. Pass it to fetch and database
   * queries.
   */
  signal: AbortSignal;
  /** The matching pattern, such as `/users/:id`. Use it for statistics instead of the path. */
  route: string | undefined;
  requestId: string;
  /**
   * Address of the direct connection, or with behindProxy, the forwarded one. Undefined if the
   * adapter doesn't provide it.
   */
  clientAddress: string | undefined;
}

/** The data that a step adds for later ones. */
type Adds<S> = S extends { around(c: never, next: (add: infer A) => Promise<Response>): unknown }
  ? A extends object
    ? A
    : unknown
  : S extends (c: never) => infer Out
    ? // biome-ignore lint/suspicious/noConfusingVoidType: void allows guards that return nothing
      [Exclude<Awaited<Out>, undefined | void>] extends [never]
      ? unknown
      : // biome-ignore lint/suspicious/noConfusingVoidType: void allows guards that return nothing
        Exclude<Awaited<Out>, undefined | void>
    : unknown;

/**
 * `c` after the steps S. Modules use it to declare what they need: `routes<Context<Base, [typeof
 * requireUser]>>()`.
 */
export type Context<C, S extends readonly unknown[]> = S extends readonly [infer H, ...infer T]
  ? Context<C & Adds<H>, T>
  : C;

/** Each step can read only what earlier steps add. */
export type Checked<C, S extends readonly unknown[]> = number extends S["length"]
  ? // While TypeScript is still inferring, the elements of S are unknown.
    unknown extends S[number]
    ? unknown
    : readonly AnyStep[]
  : Readonly<InOrder<C, S>>;
type InOrder<C, S extends readonly unknown[]> = S extends readonly [infer H, ...infer T]
  ? [Allowed<C, H>, ...InOrder<C & Adds<H>, T>]
  : [];
type Allowed<C, H> = H extends { around(c: infer Needs, next: never): unknown }
  ? C extends Needs
    ? H
    : Wrap<C, never>
  : H extends (c: never) => infer Out
    ? [Extract<Awaited<Out>, Response | Error>] extends [never]
      ? H extends Guard<C>
        ? [Extract<keyof Adds<H>, Reserved>] extends [never]
          ? H
          : "步驟不可覆蓋框架提供的欄位"
        : Explain<C, H>
      : "要拒絕請求請丟出 HttpError，不要回傳 Response"
    : Guard<C>;

/**
 * Says what's missing. Otherwise, the compiler prints a long list of incompatible function types.
 */
type Explain<C, H> = H extends (c: infer Need) => unknown
  ? [Exclude<keyof Need, keyof C>] extends [never]
    ? Need extends { params: infer P }
      ? C extends { params: infer Q }
        ? [Exclude<keyof P, keyof Q>] extends [never]
          ? Guard<C>
          : `這條路徑沒有參數 :${Extract<Exclude<keyof P, keyof Q>, string>}`
        : Guard<C>
      : Guard<C>
    : `前面的步驟沒有提供 c.${Extract<Exclude<keyof Need, keyof C>, string>}，檢查步驟的順序`
  : Guard<C>;
