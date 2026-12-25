import { env } from "cloudflare:workers";
import { createJsonLogger, setClientAddress } from "@soyts/core";
import { basicService } from "./service.ts";

// 在最外層組裝，設定錯誤時 Worker 不會啟動，不必等到第一個請求。
// 這裡不能連線，也沒有啟動與關閉的時機，所以 parts 不會執行。
const { app, jobs } = await basicService({ env, logger: createJsonLogger() });

export default {
  fetch(request: Request) {
    // 由 Cloudflare 填入，用戶端不能偽造。
    const address = request.headers.get("cf-connecting-ip");
    if (address !== null) setClientAddress(request, address);
    return app.fetch(request);
  },

  /** 由 wrangler.jsonc 的 triggers.crons 觸發，寫法要和 job 的 cron 完全相同。 */
  async scheduled({ cron }: { cron: string }) {
    const due = jobs.filter((job) => job.cron === cron);
    if (due.length === 0) throw new Error(`沒有 job 的排程是 ${cron}`);
    // 一個失敗時，其他的仍要跑完。Workers 不會通知快要到期，所以 signal 不會中止。
    const { signal } = new AbortController();
    const results = await Promise.allSettled(due.map((job) => job.run(signal)));
    const errors = results.flatMap((r) => (r.status === "rejected" ? [r.reason] : []));
    if (errors.length > 0) throw new AggregateError(errors, "job 執行失敗");
  },
};
