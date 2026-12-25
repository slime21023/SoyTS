import type { Lifecycle } from "@soyts/core";

/** What the app needs, as an interface, so the implementation can be replaced. */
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
