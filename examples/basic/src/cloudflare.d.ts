// Declares only what's used. The global types of @cloudflare/workers-types conflict with those of
// the other runtimes.
declare module "cloudflare:workers" {
  /** Configuration, secrets, and bindings. This example has only strings. */
  export const env: Readonly<Record<string, string | undefined>>;
}
