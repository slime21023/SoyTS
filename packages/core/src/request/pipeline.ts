import { until } from "./limits.ts";

type Awaitable<T> = T | Promise<T>;

/**
 * 決定請求能不能繼續。回傳學到的資料（併入 c）、什麼都不回傳表示放行，
 * 或丟出錯誤拒絕。
 */
// biome-ignore lint/suspicious/noConfusingVoidType: void 讓沒有回傳值的寫法可以通過
export type Guard<C> = (c: C) => Awaitable<object | undefined | void>;

/** 只有在呼叫 next 需要交資料時才收參數。 */
export type Next<Add> = (add: Add) => Promise<Response>;

/** 包住後面的步驟和 handler。 */
// biome-ignore lint/suspicious/noConfusingVoidType: void 讓沒有回傳值的寫法可以通過
export interface Wrap<Needs, Add extends object | void = void> {
  around(c: Needs, next: Next<Add>): Awaitable<Response>;
}

export type AnyStep = Guard<never> | Wrap<never, never>;

/** 框架放進 c 的欄位，步驟不可以覆蓋。 */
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
 * 只有純物件能併入 c。回傳 Response、Error 或其他東西的 guard 多半是想拒絕，
 * 不能當成放行。
 */
function merge(c: object, added: unknown, from: string): void {
  if (added === undefined) return;
  const prototype =
    typeof added === "object" && added !== null ? Object.getPrototypeOf(added) : undefined;
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError(`${from} 只能交出純物件。要拒絕請求就丟出 HttpError`);
  }
  for (const key of reserved) {
    if (key in (added as object)) throw new TypeError(`${from} 不可覆蓋 c.${key}`);
  }
  // JSON.parse 的結果可以有自己的 __proto__，合併時會換掉 c 的原型。
  if (Object.hasOwn(added as object, "__proto__")) {
    throw new TypeError(`${from} 不可交出 __proto__`);
  }
  Object.assign(c, added);
}

export interface Chain {
  steps: readonly AnyStep[];
  handler: (c: never) => Awaitable<Response>;
  /** 在第一個 guard 或 handler 之前檢查。放在這裡，外層的 wrap 看得到它丟出的錯誤。 */
  precheck: () => void;
  /** 時限到了就中止。每一層 wrap 的 next() 都會收到這個錯誤。 */
  deadline: AbortSignal;
  /** 最近一次從 next() 丟出的錯誤。wrap 把它轉成回應時，createApp 仍要能寫進 log。 */
  failure?: { error: unknown };
}

/** 依序執行步驟。錯誤原樣往外丟，由 wrap 或 createApp 處理。 */
export async function run(chain: Chain, c: object, index = 0, checked = false): Promise<Response> {
  const { steps, handler, precheck, deadline } = chain;
  for (let i = index; i < steps.length; i++) {
    deadline.throwIfAborted();
    const step = steps[i] as Guard<object> | Wrap<object, object>;
    if (typeof step !== "function") {
      let entered = false;
      const next = (add?: object) => {
        if (entered) return Promise.reject(new Error("next() 只能呼叫一次"));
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
