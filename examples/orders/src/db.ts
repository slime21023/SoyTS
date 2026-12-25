// 資料層的 interface 由 app 定義。這裡是記憶體實作。
import { HttpError } from "@soyts/core";

export interface User {
  id: string;
  name: string;
  role: "user" | "admin";
  passwordHash: string;
}

export interface Order {
  id: string;
  userId: string;
  item: string;
  quantity: number;
  status: "open" | "cancelled";
}

/** commit 或 rollback 之後再使用不可以寫入：逾時後 handler 仍可能繼續執行。 */
export interface Tx {
  insert(order: Omit<Order, "id" | "status">): Promise<Order>;
  /** commit 時訂單已經不是 open 就失敗。 */
  cancel(id: string): Promise<Order>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
}

export interface Database {
  userByName(name: string): Promise<User | undefined>;
  userById(id: string): Promise<User | undefined>;
  order(id: string): Promise<Order | undefined>;
  ordersOf(userId: string): Promise<Order[]>;
  allOrders(): Promise<Order[]>;
  /** 目前的訂單，之後每次改變再給一次。signal 中止時結束。 */
  watchOrder(id: string, signal: AbortSignal): AsyncIterable<Order>;
  begin(): Promise<Tx>;
}

export function memoryDatabase(users: readonly User[]): Database {
  const orders = new Map<string, Order>();
  let serial = 0;
  const watchers = new Set<() => void>();
  const changed = () => {
    for (const wake of watchers) wake();
  };
  return {
    userByName: async (name) => users.find((user) => user.name === name),
    userById: async (id) => users.find((user) => user.id === id),
    order: async (id) => orders.get(id),
    ordersOf: async (userId) => [...orders.values()].filter((order) => order.userId === userId),
    allOrders: async () => [...orders.values()],
    async *watchOrder(id, signal) {
      let sent: Order | undefined;
      while (!signal.aborted) {
        const order = orders.get(id);
        if (order && order !== sent) {
          sent = order;
          yield order;
          continue;
        }
        await new Promise<void>((resolve) => {
          const wake = () => {
            watchers.delete(wake);
            signal.removeEventListener("abort", wake);
            resolve();
          };
          watchers.add(wake);
          signal.addEventListener("abort", wake);
        });
      }
    },
    async begin() {
      // 寫入先放著，commit 才生效。
      const inserted: Order[] = [];
      const cancelled: string[] = [];
      return {
        async insert(values) {
          const order: Order = { ...values, id: String(++serial), status: "open" };
          inserted.push(order);
          return order;
        },
        async cancel(id) {
          const order = orders.get(id) as Order;
          cancelled.push(id);
          return { ...order, status: "cancelled" };
        },
        async commit() {
          // 先全部檢查再寫入，不會只寫一半。
          for (const id of cancelled) {
            const currentStatus = orders.get(id)?.status;
            if (currentStatus === "open") continue;
            throw new HttpError(409, {
              detail: "訂單狀態已經改變",
              extensions: { currentStatus },
            });
          }
          for (const order of inserted) orders.set(order.id, order);
          for (const id of cancelled) {
            orders.set(id, { ...(orders.get(id) as Order), status: "cancelled" });
          }
          changed();
        },
        async rollback() {},
      };
    },
  };
}
