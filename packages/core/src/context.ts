import type { AnyStep, Guard, Reserved, Wrap } from "./pipeline.ts";

/** 每個步驟和 handler 都拿得到的資料。 */
export interface Base {
  request: Request;
  params: object;
  /** 用戶端離線或超過時限時中止。傳給 fetch 和資料庫查詢。 */
  signal: AbortSignal;
  /** 比對到的路由樣式，例如 `/users/:id`。統計時用它，不要用路徑。 */
  route: string | undefined;
  requestId: string;
  /** 直接連線的位址，用了 behindProxy 就是代理轉送的位址。adapter 沒有提供時是 undefined。 */
  clientAddress: string | undefined;
}

/** 一個步驟交給後面的資料。 */
type Adds<S> = S extends { around(c: never, next: (add: infer A) => Promise<Response>): unknown }
  ? A extends object
    ? A
    : unknown
  : S extends (c: never) => infer Out
    ? // biome-ignore lint/suspicious/noConfusingVoidType: void 讓沒有回傳值的寫法可以通過
      [Exclude<Awaited<Out>, undefined | void>] extends [never]
      ? unknown
      : // biome-ignore lint/suspicious/noConfusingVoidType: void 讓沒有回傳值的寫法可以通過
        Exclude<Awaited<Out>, undefined | void>
    : unknown;

/**
 * 經過步驟 S 之後的 c。拆檔的模組用它宣告自己需要什麼：
 * `routes<Context<Base, [typeof requireUser]>>()`。
 */
export type Context<C, S extends readonly unknown[]> = S extends readonly [infer H, ...infer T]
  ? Context<C & Adds<H>, T>
  : C;

/** 每個步驟只能讀前面步驟提供的資料。 */
export type Checked<C, S extends readonly unknown[]> = number extends S["length"]
  ? // TypeScript 還在推導時，S 的元素是 unknown。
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

/** 說出缺了什麼，否則編譯器只會印出一長串不相容的函式型別。 */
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
