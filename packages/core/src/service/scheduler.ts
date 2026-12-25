import { Cron } from "croner";
import type { Logger } from "../logger.ts";
import type { Lifecycle } from "./lifecycle.ts";

export interface Job {
  name: string;
  /** 5 個欄位的 cron 表示式（分 時 日 月 週），或 @daily 這類別名。 */
  cron: string;
  /** IANA 時區名稱，預設 UTC。 */
  timezone?: string;
  /** signal 在關閉期限快到時中止，job 要盡快收尾並結束。 */
  run(signal: AbortSignal): Promise<void>;
}

export interface SchedulerOptions {
  logger?: Logger;
  /** 要 job 提早收尾。stop 仍會等它結束。 */
  interrupt?: AbortSignal;
}

// setTimeout 最長只能等約 24.8 天，超過要分段。
const maxDelay = 2 ** 31 - 1;

/**
 * 在目前的程序裡依時間執行 job。
 *
 * 同一個 job 不會重疊執行，執行期間經過的時間點直接略過。停機期間錯過的不補跑。
 * 多個程序各自啟用排程器時，每個程序都會執行一次。
 */
export function createScheduler(
  jobs: readonly Job[],
  { logger = console, interrupt }: SchedulerOptions = {},
): Lifecycle {
  const names = new Set<string>();
  const scheduled = jobs.map((job) => {
    if (names.has(job.name)) throw new Error(`job 名稱重複：${job.name}`);
    names.add(job.name);
    return { job, schedule: parse(job) };
  });

  const timers = new Map<Job, ReturnType<typeof setTimeout>>();
  const running = new Map<Job, Promise<void>>();
  // 有值代表排程中。每次啟動用新的一個。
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
      // 關閉逾時後重新啟動，上一次的執行可能還沒結束。略過這個時間點。
      if (running.has(job)) return arm(job, schedule, controller);
      const work = execute(job, controller.signal).finally(() => {
        running.delete(job);
        // 跑完才排下一次，所以不會重疊。已經關閉或重新啟動就不再排。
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
      logger.error("job 執行失敗", { job: job.name, error });
    }
  }

  return {
    async start() {
      if (current) throw new Error("排程器已經啟動");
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

/** 寫錯的設定在建立排程器時就丟錯誤，不等到該執行的時候。 */
function parse({ name, cron, timezone = "UTC" }: Job): Cron {
  const fail = (cause?: unknown) =>
    new Error(`job「${name}」的排程無效：${cron}（${timezone}）`, { cause });
  // croner 也接受單次的日期字串，這裡只收 cron 表示式。
  if (!cron.startsWith("@") && cron.trim().split(/\s+/).length !== 5) throw fail();
  try {
    const schedule = new Cron(cron, { mode: "5-part", timezone });
    // 時區錯誤要到計算時間時才會丟出；null 代表永遠不會觸發。
    if (schedule.nextRun() === null) throw new Error("永遠不會觸發");
    return schedule;
  } catch (cause) {
    throw fail(cause);
  }
}
