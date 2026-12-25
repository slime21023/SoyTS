// The app defines the interface of its data layer. This implementation keeps everything in memory.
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

/**
 * Must not write after a commit or rollback, because the handler can keep running after a timeout.
 */
export interface Tx {
  insert(order: Omit<Order, "id" | "status">): Promise<Order>;
  /** The commit fails if the order is no longer open by then. */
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
  /** Yields the current order, and again after every change. Ends when `signal` aborts. */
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
      // Writes are held back until the commit.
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
          // Check everything before writing, so that a commit is never half done.
          for (const id of cancelled) {
            const currentStatus = orders.get(id)?.status;
            if (currentStatus === "open") continue;
            throw new HttpError(409, {
              detail: "The status of the order has changed",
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
