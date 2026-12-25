import type { Base } from "../request/context.ts";
import type { Wrap } from "../request/pipeline.ts";

/**
 * 包住後面的步驟和 handler。要交資料給後面時寫出 Add，並用 next(add) 傳入。
 * Needs 是它需要前面步驟提供的資料。
 */
// biome-ignore lint/suspicious/noConfusingVoidType: void 讓沒有回傳值的寫法可以通過
export function wrap<Add extends object | void = void, Needs = Base>(
  around: Wrap<Needs, Add>["around"],
): Wrap<Needs, Add> {
  return { around };
}
