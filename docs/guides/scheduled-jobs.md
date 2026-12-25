# Run scheduled jobs

A job is a plain object with a name, a cron expression, and a function. Return your jobs from `service.ts`, and `run` executes them in the same process as your app.

## Add a job

This service deletes expired sessions every hour:

```ts
// service.ts
import { createApp, type DefineService, type Job, type Logger, routes, validate } from "@soyts/core";
import * as v from "valibot";

const Config = v.object({
  PORT: v.pipe(v.optional(v.string(), "3000"), v.transform(Number)),
  RUN_JOBS: v.pipe(v.optional(v.picklist(["true", "false"]), "true"), v.transform((s) => s === "true")),
});

const { get } = routes();

function purgeSessions(sessions: Map<string, { expiresAt: number }>, logger: Logger): Job {
  return {
    name: "purge-sessions",
    cron: "0 * * * *",
    async run(signal) {
      for (const [id, session] of sessions) {
        signal.throwIfAborted();
        if (session.expiresAt < Date.now()) sessions.delete(id);
      }
      logger.info("Purged expired sessions");
    },
  };
}

export const myService = (async ({ env, logger }) => {
  const config = await validate(Config, env);
  const sessions = new Map<string, { expiresAt: number }>();
  return {
    app: createApp([get("/health").handle(() => new Response("ok"))], { logger }),
    port: config.PORT,
    jobs: config.RUN_JOBS ? [purgeSessions(sessions, logger)] : [],
  };
}) satisfies DefineService;
```

`cron` takes five fields (minute, hour, day of month, month, day of week) or an alias such as `@daily`. Times are in UTC unless you set `timezone` to an IANA name such as `Asia/Taipei`.

If a schedule is invalid or two jobs share a name, the service fails to start. The check runs before any part starts.

## Know when a job runs

- Jobs are scheduled after the HTTP server starts.
- A job never overlaps itself. If a run is still going at the next scheduled time, that time is skipped.
- Runs missed while the process was down aren't made up.
- A failed run is logged and not retried. The job runs again at its next scheduled time.

## Stop cleanly

After a shutdown signal, no new runs start, even during `shutdownDelayMs`. Runs already in progress get time to finish.

When three quarters of `shutdownTimeoutMs` has passed (6 seconds by default), the `signal` passed to `run` aborts. Check it in loops, and pass it to calls that accept a signal. The remaining time is for the job to clean up and for your parts to stop. If a job ignores the signal until the timeout, the process exits with code 1.

## Run a job once across replicas

Every process that has the job enabled runs it, because the scheduler doesn't coordinate between processes. With three replicas, the job runs three times.

To avoid duplicate work, deploy one replica that runs jobs, and turn jobs off in the others. The service in this guide does that with `RUN_JOBS=false`.

That isn't a guarantee: during a rolling update, the old and new replicas can both run the job. If a duplicate would cause harm, such as a second email, make each replica claim the scheduled time in shared storage first. In PostgreSQL, use a table with a primary key on the job and the time:

```sql
CREATE TABLE job_runs (job text, slot timestamptz, PRIMARY KEY (job, slot));
```

Only the replica that inserts the row does the work:

```ts
async run() {
  // Cron schedules have one-minute precision.
  const slot = new Date(Math.floor(Date.now() / 60_000) * 60_000);
  const claimed = await db.query(
    "INSERT INTO job_runs (job, slot) VALUES ('daily-report', $1) ON CONFLICT DO NOTHING",
    [slot],
  );
  if (claimed.rowCount === 1) await sendReport();
}
```

A lock alone isn't enough. Replicas start a few milliseconds apart, so a short job can finish and release its lock before the next replica tries to take it.

If the work fails after the claim, no other replica picks it up.

## Test a job

Call `run` directly:

```ts
await job.run(new AbortController().signal);
```

To check which jobs a configuration enables, call your service function and read `jobs`. To check their names and schedules too, pass them to `createScheduler`, which throws if one is invalid:

```ts
import { createScheduler } from "@soyts/core/host";

const service = await myService({ env: { RUN_JOBS: "true" }, logger: console });
createScheduler(service.jobs);
```

## Related

- To record a trace span and a duration for each run, wrap the job in `observed` from `@soyts/otel`. See [Record traces and metrics](observability.md#record-traces-and-metrics).
- Cloudflare Workers has no long-running process, so the platform triggers jobs instead. See [Run jobs on Workers](workers.md#run-jobs-on-workers).
