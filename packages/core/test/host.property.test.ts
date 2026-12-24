import { test } from "bun:test";
import assert from "node:assert/strict";
import * as fc from "fast-check";
import { runOn } from "../src/host.ts";
import { bestEffortStop, type Lifecycle, type Logger } from "../src/index.ts";

const RUNS = Number(process.env.RUNS ?? 1000);
const app = { fetch: async () => new Response() };
const turn = () => new Promise((resolve) => setTimeout(resolve, 0));

test("訊號不論何時到達，啟動過的元件都會關閉，結束代碼正確", async () => {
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

        const failed = messages.includes("啟動失敗");
        const interrupted = !failed && !messages.includes("服務已啟動");
        seen[failed ? "failed" : interrupted ? "interrupted" : "clean"]++;
        // 真正的 exit 會結束程序，所以只看第一次。
        assert.equal(exits[0], failed ? 1 : 0);
        assert.deepEqual([...up], [], "有元件沒關閉");
      },
    ),
    { numRuns: RUNS },
  );
  assert.ok(Math.min(...Object.values(seen)) > RUNS / 50, JSON.stringify(seen));
}, 60_000);

// 沒有人處理的 rejection 會結束 Node.js 程序。bun test 遇到時會讓測試失敗。
test("bestEffortStop 不論元件如何失敗、期限何時到，都不丟出錯誤", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom("absent", "ok", "reject", "throw", "hang"),
      fc.constantFrom("before", "during", "after", "never"),
      async (kind, deadline) => {
        const warnings: string[] = [];
        const logger: Logger = { info() {}, error() {}, warn: (m) => void warnings.push(m) };
        const outer = new AbortController();
        const expire = (when: string) => {
          if (when === deadline) outer.abort(new Error("期限到了"));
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
