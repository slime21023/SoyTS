import { Cron } from "croner";
import type { Logger } from "../logger.ts";
import type { Lifecycle } from "./lifecycle.ts";

/** A function that runs on a schedule. List it in the `jobs` of your `Service`. */
export interface Job {
  /** Identifies the job in logs. Must be unique within a service. */
  name: string;
  /**
   * Five cron fields (minute, hour, day of month, month, day of week) or an alias such as `@daily`.
   * An invalid schedule stops the service from starting.
   */
  cron: string;
  /** IANA time zone name. Defaults to UTC. */
  timezone?: string;
  /**
   * Does the work. If it rejects, the error is logged and the run isn't retried.
   *
   * `signal` aborts when the shutdown deadline is close. Clean up and return soon after.
   */
  run(signal: AbortSignal): Promise<void>;
}

export interface SchedulerOptions {
  logger?: Logger;
  /** Aborts the signal of running jobs early. `stop` still waits for them to finish. */
  interrupt?: AbortSignal;
}

// setTimeout can wait at most about 24.8 days, so longer waits are split.
const maxDelay = 2 ** 31 - 1;

/**
 * Runs jobs on schedule in the current process. `run` does this for you, so call it directly only
 * in an adapter, or in a test to check that schedules are valid.
 *
 * A job never overlaps itself: times that pass during a run are skipped. Runs missed while the
 * process was down aren't made up. Schedulers in different processes don't coordinate.
 *
 * @throws If a schedule is invalid or two jobs have the same name.
 */
export function createScheduler(
  jobs: readonly Job[],
  { logger = console, interrupt }: SchedulerOptions = {},
): Lifecycle {
  const names = new Set<string>();
  const scheduled = jobs.map((job) => {
    if (names.has(job.name)) throw new Error(`Duplicate job name: ${job.name}`);
    names.add(job.name);
    return { job, schedule: parse(job) };
  });

  const timers = new Map<Job, ReturnType<typeof setTimeout>>();
  const running = new Map<Job, Promise<void>>();
  // Set while the scheduler is running. Each start creates a new one.
  let current: AbortController | undefined;

  function arm(job: Job, schedule: Cron, controller: AbortController): void {
    const next = schedule.nextRun(new Date());
    if (next === null) return;

    const wait = () => {
      const delay = next.getTime() - Date.now();
      if (delay > 0) timers.set(job, setTimeout(wait, Math.min(delay, maxDelay)));
      else fire();
    };
    const fire = () => {
      // After a stop that timed out and a restart, the previous run may still be going. Skip this time.
      if (running.has(job)) return arm(job, schedule, controller);
      const work = execute(job, controller.signal).finally(() => {
        running.delete(job);
        // Scheduling the next run only now prevents overlap. A stop or restart ends this chain.
        if (current === controller) arm(job, schedule, controller);
      });
      running.set(job, work);
    };
    wait();
  }

  async function execute(job: Job, signal: AbortSignal): Promise<void> {
    try {
      await job.run(interrupt ? AbortSignal.any([signal, interrupt]) : signal);
    } catch (error) {
      logger.error("Job failed", { job: job.name, error });
    }
  }

  return {
    async start() {
      if (current) throw new Error("The scheduler has already started");
      current = new AbortController();
      for (const { job, schedule } of scheduled) arm(job, schedule, current);
    },
    async stop(signal) {
      const controller = current;
      current = undefined;
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      if (!controller) return;

      await new Promise<void>((resolve, reject) => {
        const abort = () => {
          controller.abort(signal.reason);
          reject(signal.reason);
        };
        if (signal.aborted) abort();
        else signal.addEventListener("abort", abort, { once: true });
        void Promise.all(running.values()).then(() => {
          signal.removeEventListener("abort", abort);
          resolve();
        });
      });
    },
  };
}

function parse({ name, cron, timezone = "UTC" }: Job): Cron {
  const fail = (cause?: unknown) =>
    new Error(`Invalid schedule for the job "${name}": ${cron} (${timezone})`, { cause });
  // croner also accepts a date string for a single run. Only cron expressions are allowed here.
  if (!cron.startsWith("@") && cron.trim().split(/\s+/).length !== 5) throw fail();
  try {
    const schedule = new Cron(cron, { mode: "5-part", timezone });
    // croner reports a bad time zone only when it computes a time. null means it never fires.
    if (schedule.nextRun() === null) throw new Error("It never runs");
    return schedule;
  } catch (cause) {
    throw fail(cause);
  }
}
