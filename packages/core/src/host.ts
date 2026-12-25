// Everything that adapters need. Apps don't use this entry point.
export { type Connection, serve } from "./app/connection.ts";
export { isLogged } from "./request/exchange.ts";
export {
  type Accept,
  isWebSocketRequest,
  maxSocketBytes,
  type Receiver,
  type Transport,
  type Upgrade,
} from "./responses/socket.ts";
export { type StartOptions, startAll } from "./service/lifecycle.ts";
export { type Host, runOn } from "./service/run.ts";
export { createScheduler, type SchedulerOptions } from "./service/scheduler.ts";
export {
  isValidHost,
  type ServeOptions,
  type Server,
  serverUrl,
  unsupportedMethods,
} from "./service/server.ts";
