import { noConnection } from "./app/connection.ts";
import { type AppOptions, createApp } from "./app/create-app.ts";
import { type Route, routes } from "./app/routes.ts";
import type { Base } from "./request/context.ts";
import type { Receiver, SocketMessage, Upgrade } from "./responses/socket.ts";
import { canonicalSegment } from "./router/path.ts";
import type { Params } from "./router/pattern.ts";

/** 外層 group 要提供的資料，不含框架自己放的欄位。 */
type Outer<Needs> = Omit<Needs, keyof Base>;
type AllParams<Needs, P extends string> = Params<P> &
  (Needs extends { params: infer Q } ? Q : unknown);

type Given<Needs> = keyof Outer<Needs> extends never
  ? { given?: undefined }
  : { given: Outer<Needs> };
type PathParams<T> = keyof T extends never ? { params?: undefined } : { params: T };

/** 沒有必填的欄位時可以整個省略。 */
type Args<T> = object extends T
  ? [input?: T, options?: AppOptions]
  : [input: T, options?: AppOptions];

export type SendInput<Needs, P extends string> = Given<Needs> &
  PathParams<AllParams<Needs, P>> & {
    /** FormData、URLSearchParams 和 Blob 原樣送出，其他的以 JSON 送出。 */
    body?: unknown;
    query?: Record<string, string>;
    headers?: Record<string, string>;
  };

/** 網址無法表示時回傳 undefined，例如 `..` 會被當成上一層，請求就送到別的路由。 */
function encodeSegment(value: string): string | undefined {
  if (value === "" || !value.isWellFormed()) return;
  return canonicalSegment(encodeURIComponent(value));
}

/** 只含這條路由的 app，和送給它的請求。 */
function prepare(route: Route<never>, input: object = {}, options?: AppOptions) {
  const {
    given,
    params = {},
    body,
    query = {},
    headers = {},
  } = input as {
    given?: object;
    params?: Record<string, string>;
    body?: unknown;
    query?: Record<string, string>;
    headers?: Record<string, string>;
  };

  const own = new Set([...route.path.matchAll(/\/[:*]([\w$]+)/g)].map((match) => match[1]));
  // 不在路由裡的參數屬於外層的前綴。
  const prefix = Object.keys(params)
    .filter((name) => !own.has(name))
    .map((name) => `/:${name}`)
    .join("");
  const { bypasses: _, ...limits } = route.options;
  const target = { ...route, options: limits } as unknown as Route<Base>;
  const provide = () => ({ ...given });
  const app = createApp([routes().group(prefix || "/", [provide], [target])], options);

  const local = prefix && route.path === "/" ? "" : route.path;
  const path = `${prefix}${local}`.replace(/\/([:*])([\w$]+)/g, (_match, kind, name) => {
    const value = params[name];
    if (value === undefined) throw new TypeError(`缺少路徑參數 ${name}`);
    const parts = kind === "*" ? value.split("/") : [value];
    const segments = parts.map((part, i) => {
      // * 參數可以用斜線結尾。
      const trailing = kind === "*" && part === "" && i === parts.length - 1;
      const segment = trailing ? "" : encodeSegment(part);
      if (segment === undefined) {
        throw new TypeError(`路徑參數 ${name} 不能是 ${JSON.stringify(value)}，網址無法表示這個值`);
      }
      return segment;
    });
    return `/${segments.join("/")}`;
  });
  const search = new URLSearchParams(query).toString();
  const init: RequestInit =
    body === undefined ||
    body instanceof FormData ||
    body instanceof URLSearchParams ||
    body instanceof Blob
      ? { headers, ...(body !== undefined && { body }) }
      : {
          headers: { "content-type": "application/json", ...headers },
          body: JSON.stringify(body),
        };
  const request = new Request(`http://localhost${path}${search && `?${search}`}`, {
    method: route.method,
    ...init,
  });
  return { app, request };
}

/**
 * 只對一條路由送出請求，不需要登入或組裝整個 app。
 * 外層 group 的資料用 given 直接提供，其餘照正式流程執行：驗證、步驟、時限與錯誤轉換。
 *
 * 外層 group 的步驟不會執行，所以它不能證明路由受到保護。存取控制要用完整的 app 測試。
 */
export async function send<Needs, P extends string>(
  route: Route<Needs, P>,
  ...[input, options]: Args<SendInput<Needs, P>>
): Promise<Response> {
  const { app, request } = prepare(route as Route<never>, input, options);
  return await app.fetch(request);
}

/** 測試裡的用戶端。 */
export interface TestSocket {
  send(message: SocketMessage): void;
  /** 下一則收到的訊息。連線結束後是 undefined。 */
  receive(): Promise<SocketMessage | undefined>;
  close(): void;
  /** 連線結束時的代碼。用戶端自己關閉時是 1005。 */
  readonly closed: Promise<number>;
}

/**
 * 只對一條 `socket` 路由建立連線，不必啟動伺服器。參數和 `send` 相同，步驟照正式流程執行。
 * 連線被拒絕時丟出錯誤，cause 是收到的 Response。
 */
export async function connect<Needs, P extends string>(
  route: Route<Needs, P>,
  ...[input, options]: Args<Omit<SendInput<Needs, P>, "body">>
): Promise<TestSocket> {
  const headers = {
    connection: "Upgrade",
    upgrade: "websocket",
    "sec-websocket-version": "13",
    "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
    ...(input as { headers?: Record<string, string> } | undefined)?.headers,
  };
  const { app, request } = prepare(route as Route<never>, { ...input, headers }, options);

  let receiver: Receiver | undefined;
  const received: SocketMessage[] = [];
  const waiting: ((message: SocketMessage | undefined) => void)[] = [];
  const closed = Promise.withResolvers<number>();
  let open = true;
  const finish = (code: number) => {
    if (!open) return;
    open = false;
    closed.resolve(code);
    for (const resolve of waiting.splice(0)) resolve(undefined);
    receiver?.closed();
  };
  const upgrade: Upgrade = (accept) => {
    receiver = accept.open({
      send(message) {
        const next = waiting.shift();
        if (next) next(message);
        else received.push(message);
        return undefined;
      },
      close: finish,
      // 測試不必限制速度，但要和正式的 adapter 一樣不會因為來不及處理而關閉。
      pause() {},
    });
    return new Response(null);
  };

  const response = await app.serve(request, { ...noConnection, upgrade });
  if (!receiver) throw new Error(`連線被拒絕：${response.status}`, { cause: response });
  const { message } = receiver;
  return {
    send(data) {
      if (open) message(data);
    },
    async receive() {
      if (received.length > 0 || !open) return received.shift();
      return new Promise((resolve) => waiting.push(resolve));
    },
    close: () => finish(1005),
    closed: closed.promise,
  };
}
