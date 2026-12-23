/**
 * Add 是這個 middleware 交給後續的資料。宣告後，呼叫 next 時必須傳入。
 * 不提供資料時省略，直接呼叫 next()。
 */
// biome-ignore lint/suspicious/noConfusingVoidType: void 讓不提供資料的 middleware 可以直接呼叫 next()
export type Middleware<Add extends object | void = void> = (
  request: Request,
  next: (add: Add) => Promise<Response>,
) => Response | Promise<Response>;

/** 任何一種 middleware。用在只需要收下、不在意它提供什麼的地方。 */
export type AnyMiddleware = (
  request: Request,
  // biome-ignore lint/suspicious/noExplicitAny: 要能收下任何 Add 的 Middleware
  next: (add?: any) => Promise<Response>,
) => Response | Promise<Response>;

// 用 [Add] 包住，避免聯集被拆開後變成交集。
type AddOf<M> = M extends (request: Request, next: (add: infer Add) => never) => unknown
  ? [Add] extends [object]
    ? Add
    : unknown
  : unknown;

type Merge<M extends readonly unknown[]> = M extends readonly [infer Head, ...infer Tail]
  ? AddOf<Head> & Merge<Tail>
  : unknown;

/**
 * 依序合併每個 middleware 提供的資料。
 * M 必須是 tuple；長度不定的陣列推導不出內容，結果是空物件。
 */
export type Context<M extends readonly unknown[]> = object & Merge<M>;

/** 由外往內執行 middleware 並累積資料，最後交給 last。 */
export function runMiddleware(
  middleware: readonly AnyMiddleware[],
  request: Request,
  last: (context: object) => Promise<Response>,
): Promise<Response> {
  const step = async (index: number, context: object): Promise<Response> => {
    const current = middleware[index];
    if (current === undefined) return await last(context);
    return await current(request, (add) => step(index + 1, { ...context, ...add }));
  };
  return step(0, {});
}
