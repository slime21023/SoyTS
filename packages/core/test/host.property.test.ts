import { test } from "bun:test";
import assert from "node:assert/strict";
import * as fc from "fast-check";
import { runOn } from "../src/host.ts";
import { bestEffortStop, type Lifecycle, type Logger } from "../src/index.ts";

const RUNS = Number(process.env.RUNS ?? 1000);
const app = { fetch: async () => new Response() };
const turn = () => new Promise((resolve) => setTimeout(resolve, 0));

test("started parts stop and the exit code is right, whenever the signal arrives", async () => {
  const seen = { failed: 0, clean: 0, interrupted: 0 };
  await fc.assert(
    fc.asyncProperty(
      fc.scheduler(),
      fc.array(fc.constantFrom("ok", "ok", "ok", "fail"), { maxLength: 4 }),
      async (s, kinds) => {
        const up = new Set<number>();
        const exits: number[] = [];
        const messages: string[] = [];
        const log = (message: string) => void messages.push(message);
        const logger: Logger = { info: log, warn: log, error: log };
        let signal = () => {};

        const part = (kind: string, i: number): Required<Lifecycle> => ({
          async start() {
            await s.schedule(Promise.resolve());
            if (kind === "fail") throw new Error(`start ${i}`);
            up.add(i);
          },
          async stop() {
            await s.schedule(Promise.resolve());
            up.delete(i);
          },
        });
        void s.schedule(Promise.resolve()).then(() => signal());
        const running = runOn(
          {
            env: {},
            createServer: () => ({ url: new URL("http://localhost/"), ...part("ok", -1) }),
            onSignal: (listener) => {
              signal = listener;
            },
            exit: (code) => void exits.push(code),
          },
          () => s.schedule(Promise.resolve({ app, port: 0, parts: kinds.map(part) })),
          { logger },
        );
        await s.waitFor(running);
        await s.waitIdle();
        await turn();

        const failed = messages.includes("Startup failed");
        const interrupted = !failed && !messages.includes("Service started");
        seen[failed ? "failed" : interrupted ? "interrupted" : "clean"]++;
        // A real exit ends the process, so only the first one counts.
        assert.equal(exits[0], failed ? 1 : 0);
        assert.deepEqual([...up], [], "A part wasn't stopped");
      },
    ),
    { numRuns: RUNS },
  );
  assert.ok(Math.min(...Object.values(seen)) > RUNS / 50, JSON.stringify(seen));
}, 60_000);

// An unhandled rejection ends a Node.js process. bun test fails the test when there is one.
test("bestEffortStop never throws, however the part fails and whenever time runs out", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom("absent", "ok", "reject", "throw", "hang"),
      fc.constantFrom("before", "during", "after", "never"),
      async (kind, deadline) => {
        const warnings: string[] = [];
        const logger: Logger = { info() {}, error() {}, warn: (m) => void warnings.push(m) };
        const outer = new AbortController();
        const expire = (when: string) => {
          if (when === deadline) outer.abort(new Error("Time is up"));
        };
        const stop = () => {
          if (kind === "throw") throw new Error("throw");
          if (kind === "reject") return Promise.reject(new Error("reject"));
          return kind === "hang" ? new Promise<void>(() => {}) : Promise.resolve();
        };

        expire("before");
        const part = bestEffortStop(kind === "absent" ? {} : { stop }, {
          name: "part",
          logger,
          timeoutMs: 2,
        });
        const stopping = part.stop?.(outer.signal);
        expire("during");
        await stopping;
        expire("after");
        await turn();
        const bad = kind === "reject" || kind === "throw" || kind === "hang";
        assert.equal(warnings.length, bad ? 1 : 0);
      },
    ),
    { numRuns: Math.min(RUNS, 300) },
  );
}, 60_000);
