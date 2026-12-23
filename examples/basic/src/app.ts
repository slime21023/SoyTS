import type { App } from "@soyts/core";

export const app: App = {
  fetch: () => new Response("hello from SoyTS"),
};
