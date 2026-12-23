import { serve } from "@soyts/adapter-bun";
import { createExampleApp } from "./app.ts";

const app = createExampleApp({ greet: (name) => `hello, ${name}` });
const server = serve(app, { port: Number(process.env.PORT ?? 3000) });
console.log(server.url.href);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => void server.stop(AbortSignal.timeout(10_000)));
}
