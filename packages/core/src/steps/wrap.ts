import type { Base } from "../request/context.ts";
import type { Wrap } from "../request/pipeline.ts";

/**
 * Creates a step that runs code before and after the steps and handler that follow. To add data for
 * them, declare it as Add and pass it to `next(add)`, which can be called once. Needs is what
 * earlier steps have to provide.
 */
// biome-ignore lint/suspicious/noConfusingVoidType: void allows wraps that add nothing
export function wrap<Add extends object | void = void, Needs = Base>(
  around: Wrap<Needs, Add>["around"],
): Wrap<Needs, Add> {
  return { around };
}
