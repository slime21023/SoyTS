import { env } from "cloudflare:workers";
import { createFetch } from "@soyts/adapter-workers";
import { createJsonLogger } from "@soyts/core";
import { basicService } from "./service.ts";

// Assembled at the top level, so that invalid configuration keeps the Worker from starting instead
// of failing the first request. Connections aren't possible here, and nothing starts or stops, so
// `parts` don't run.
const { app, jobs } = await basicService({ env, logger: createJsonLogger() });

export default {
  fetch: createFetch(app),

  /** Called by triggers.crons in wrangler.jsonc, which must match the `cron` of the job exactly. */
  async scheduled({ cron }: { cron: string }) {
    const due = jobs.filter((job) => job.cron === cron);
    if (due.length === 0) throw new Error(`No job has the schedule ${cron}`);
    // If one job fails, the others still have to finish. Workers doesn't announce that time is
    // running out, so this signal never aborts.
    const { signal } = new AbortController();
    const results = await Promise.allSettled(due.map((job) => job.run(signal)));
    const errors = results.flatMap((r) => (r.status === "rejected" ? [r.reason] : []));
    if (errors.length > 0) throw new AggregateError(errors, "Jobs failed");
  },
};
