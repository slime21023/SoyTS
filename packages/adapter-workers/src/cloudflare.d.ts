// Declares only what's used. The global types of @cloudflare/workers-types conflict with those of
// the other runtimes.
declare module "cloudflare:workers" {
  export function waitUntil(promise: Promise<unknown>): void;
}
