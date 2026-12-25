import { noConnection } from "./app/connection.ts";
import { type AppOptions, createApp } from "./app/create-app.ts";
import { type Route, routes } from "./app/routes.ts";
import type { Base } from "./request/context.ts";
import type { Receiver, SocketMessage, Upgrade } from "./responses/socket.ts";
import { canonicalSegment } from "./router/path.ts";
import type { Params } from "./router/pattern.ts";

/** The data outer groups have to add, without the framework's own fields. */
type Outer<Needs> = Omit<Needs, keyof Base>;
type AllParams<Needs, P extends string> = Params<P> &
  (Needs extends { params: infer Q } ? Q : unknown);

type Given<Needs> = keyof Outer<Needs> extends never
  ? { given?: undefined }
  : { given: Outer<Needs> };
type PathParams<T> = keyof T extends never ? { params?: undefined } : { params: T };

/** The input can be left out if nothing in it is required. */
type Args<T> = object extends T
  ? [input?: T, options?: AppOptions]
  : [input: T, options?: AppOptions];

export type SendInput<Needs, P extends string> = Given<Needs> &
  PathParams<AllParams<Needs, P>> & {
    /**
     * FormData, URLSearchParams, and Blob are sent as they are. Everything else is sent as JSON.
     */
    body?: unknown;
    query?: Record<string, string>;
    headers?: Record<string, string>;
  };

/**
 * Returns undefined if a URL can't express the value. For example, `..` means the parent, so the
 * request would go to another route.
 */
function encodeSegment(value: string): string | undefined {
  if (value === "" || !value.isWellFormed()) return;
  return canonicalSegment(encodeURIComponent(value));
}

/** An app with only this route, and the request to send to it. */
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
  // Parameters that aren't in the route belong to the prefix of an outer group.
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
    if (value === undefined) throw new TypeError(`Missing path parameter ${name}`);
    const parts = kind === "*" ? value.split("/") : [value];
    const segments = parts.map((part, i) => {
      // A * parameter can end with a slash.
      const trailing = kind === "*" && part === "" && i === parts.length - 1;
      const segment = trailing ? "" : encodeSegment(part);
      if (segment === undefined) {
        throw new TypeError(
          `The path parameter ${name} can't be ${JSON.stringify(value)}, because a URL can't express it`,
        );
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
 * Sends a request to a single route, without signing in or assembling the whole app. Pass the data
 * from outer groups as `given`. Validation, steps, limits, and error handling work as in
 * production.
 *
 * The steps of outer groups don't run, so this can't show that a route is protected. Test access
 * control with the complete app.
 */
export async function send<Needs, P extends string>(
  route: Route<Needs, P>,
  ...[input, options]: Args<SendInput<Needs, P>>
): Promise<Response> {
  const { app, request } = prepare(route as Route<never>, input, options);
  return await app.fetch(request);
}

/** The client side of a connection in a test. */
export interface TestSocket {
  send(message: SocketMessage): void;
  /** The next message. Undefined after the connection has ended. */
  receive(): Promise<SocketMessage | undefined>;
  close(): void;
  /** The code the connection ended with. It's 1005 if the client closed it. */
  readonly closed: Promise<number>;
}

/**
 * Connects to a single `socket` route without starting a server. It takes the same arguments as
 * `send`, and the steps work as in production.
 *
 * If the connection is rejected, it throws an error whose `cause` is the Response.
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
      // A test doesn't need to slow down, but like a real adapter, it must not close connections
      // that can't keep up.
      pause() {},
    });
    return new Response(null);
  };

  const response = await app.serve(request, { ...noConnection, upgrade });
  if (!receiver)
    throw new Error(`The connection was rejected: ${response.status}`, { cause: response });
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
