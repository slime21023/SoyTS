import type { Lifecycle } from "@soyts/core";

/** app 需要的能力用 interface 描述，實作可以替換。 */
export interface VisitCounter extends Lifecycle {
  next(name: string): number;
}

export function memoryCounter(): VisitCounter {
  const visits = new Map<string, number>();
  return {
    next(name) {
      const count = (visits.get(name) ?? 0) + 1;
      visits.set(name, count);
      return count;
    },
    stop: async () => visits.clear(),
  };
}
