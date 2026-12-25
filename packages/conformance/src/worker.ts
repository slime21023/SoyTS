/** Runs a Worker with `wrangler dev`. It uses workerd, the same runtime as production. */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

export interface RunningWorker {
  readonly url: string;
  /** Waits until the output matches. */
  waitFor(pattern: RegExp): Promise<RegExpExecArray>;
  stop(): Promise<void>;
}

/** `config` is the path of the wrangler configuration. */
export async function startWorker(config: string): Promise<RunningWorker> {
  const manifest = createRequire(import.meta.url).resolve("wrangler/package.json");
  const wrangler = join(dirname(manifest), "bin", "wrangler.js");
  const args = ["dev", "--config", config, "--ip", "127.0.0.1", "--port", "0"];
  const child = spawn("node", [wrangler, ...args, "--inspector-port", "0"], {
    env: {
      ...process.env,
      CI: "true",
      NO_COLOR: "1",
      WRANGLER_SEND_METRICS: "false",
      WRANGLER_HIDE_BANNER: "true",
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  let output = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    output += chunk;
  });
  const exited = once(child, "exit");

  const waitFor = async (pattern: RegExp) => {
    for (;;) {
      const found = pattern.exec(output);
      if (found) return found;
      if (child.exitCode !== null) throw new Error(`wrangler exited:\n${output}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };
  const [, url] = await waitFor(/Ready on (http:\S+)/);
  return {
    url: url as string,
    waitFor,
    async stop() {
      child.kill();
      await exited;
    },
  };
}
