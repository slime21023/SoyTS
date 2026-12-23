import { serve } from "@soyts/adapter-bun";
import { app } from "./app.ts";

const server = serve(app, { port: Number(process.env.PORT ?? 3000) });
console.log(server.url.href);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => void server.stop());
}
