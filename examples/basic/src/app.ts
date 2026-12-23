import { createApp, route } from "@soyts/core";

export interface Greeter {
  greet(name: string): string;
}

export const createExampleApp = (greeter: Greeter) =>
  createApp({
    routes: [
      route("GET", "/", () => new Response("hello from SoyTS")),
      route("GET", "/hello/:name", (_request, { name }) => new Response(greeter.greet(name))),
    ],
  });
