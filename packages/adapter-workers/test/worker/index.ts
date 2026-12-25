/** A Worker for tests. It has to behave like the WebSocket cases in @soyts/conformance expect. */
import {
  behindProxy,
  createApp,
  events,
  HttpError,
  type Logger,
  routes,
  type StandardSchemaV1,
  ValidationError,
} from "@soyts/core";
import { createFetch } from "../../src/index.ts";

const { get, group, socket } = routes();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const requireToken = (c: { request: Request }) => {
  if (!new URL(c.request.url).searchParams.has("token")) throw new HttpError(401);
};
const echo = socket("/echo").handle(async (c) => {
  for await (const message of c.socket) {
    if (message === "bye") return;
    await c.socket.send(message);
  }
});

const text: StandardSchemaV1<string> = {
  "~standard": { version: 1, vendor: "test", validate: (value) => ({ value: value as string }) },
};
const Notices = events({ notice: text });

// The tests can read only stdout, and console.error writes to stderr.
const logger: Logger = {
  info: console.log,
  warn: console.log,
  error: (message, fields) => console.log(message, fields?.path),
};

const app = createApp(
  [
    get("/").handle((c) => new Response(c.clientAddress)),
    get("/broken-events").handle((c) =>
      Notices.respond(c, async function* () {
        yield { event: "notice", data: "hi" };
        throw new Error("boom");
      }),
    ),
    echo,
    group("/guarded", [requireToken], [echo]),
    socket("/fail").handle(() => {
      throw new Error("boom");
    }),
    socket("/refuse").handle(() => {
      throw new ValidationError([{ message: "no", path: [] }]);
    }),
    socket("/close").handle((c) => c.socket.close(4001, "done")),
    socket("/small", { maxMessageBytes: 10 }).handle(async (c) => {
      for await (const _ of c.socket);
    }),
    // Never reads messages, so the connection closes when too many pile up.
    socket("/slow", { maxMessageBytes: 1000 }).handle(async (c) => {
      while (!c.signal.aborted) await sleep(10);
    }),
    socket("/steady", { maxMessageBytes: 1000 }).handle(async (c) => {
      let count = 0;
      for await (const message of c.socket) {
        await sleep(5);
        await c.socket.send(`${count++} ${message.length}`);
      }
    }),
    socket("/leave").handle(async (c) => {
      try {
        for await (const _ of c.socket);
      } finally {
        // Cleanup after a disconnect can wait for things too.
        await sleep(200);
        await c.socket.send("too late");
        console.log(`cleaned ${new URL(c.request.url).search} ${c.signal.aborted}`);
      }
    }),
    socket("/flood").handle(async (c) => {
      let sent = 0;
      while (!c.signal.aborted) {
        await c.socket.send("tick");
        sent++;
      }
      console.log(`flood stopped ${sent > 0}`);
    }),
  ],
  { logger },
);
const proxied = createFetch(behindProxy(createApp([echo]), { hops: 1 }));
const handle = createFetch(app);

export default {
  fetch: (request: Request) =>
    request.headers.has("x-forwarded-for") ? proxied(request) : handle(request),
};
