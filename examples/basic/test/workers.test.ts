import { afterAll, beforeAll, expect, test } from "bun:test";
import { join } from "node:path";
import { basicService } from "../src/service.ts";

const root = join(import.meta.dir, "..");
const wrangler = join(root, "node_modules", "wrangler", "bin", "wrangler.js");
const config = join(root, "wrangler.jsonc");

let child: Bun.Subprocess<"ignore", "pipe", "inherit">;
let url: string;
let output = "";

/** 等輸出裡出現符合的內容。 */
async function waitFor(pattern: RegExp): Promise<RegExpExecArray> {
  for (;;) {
    const found = pattern.exec(output);
    if (found) return found;
    if (child.exitCode !== null) throw new Error(`wrangler 已結束：\n${output}`);
    await Bun.sleep(50);
  }
}

// wrangler dev 用 workerd 執行，和正式環境是同一個運行時。
beforeAll(async () => {
  child = Bun.spawn(
    ["node", wrangler, "dev", "--config", config, "--ip", "127.0.0.1", "--port", "0"],
    {
      env: {
        ...process.env,
        CI: "true",
        NO_COLOR: "1",
        WRANGLER_SEND_METRICS: "false",
        WRANGLER_HIDE_BANNER: "true",
      },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "inherit",
    },
  );
  void (async () => {
    const decoder = new TextDecoder();
    for await (const chunk of child.stdout) output += decoder.decode(chunk, { stream: true });
  })();
  url = (await waitFor(/Ready on (http:\S+)/))[1] as string;
}, 60_000);

afterAll(async () => {
  child.kill();
  await child.exited;
});

const trigger = async (cron: string) => {
  const query = new URLSearchParams({ cron, format: "json" });
  const response = await fetch(new URL(`/cdn-cgi/local/scheduled?${query}`, url));
  return (await response.json()) as { outcome: string };
};

test("同一份 app 在 Workers 上執行", async () => {
  const greeting = await fetch(new URL("/hello/soy", url), {
    headers: { "cf-connecting-ip": "203.0.113.7" },
  });
  expect(await greeting.text()).toBe("hello, soy (1)");
  const id = greeting.headers.get("x-request-id");
  expect(id).toBeTruthy();

  const missing = await fetch(new URL("/nothing", url));
  expect(missing.status).toBe(404);
  expect(missing.headers.get("content-type")).toBe("application/problem+json");

  const [line] = await waitFor(new RegExp(`\\{.*"requestId":"${id}".*\\}`));
  expect(JSON.parse(line)).toMatchObject({
    route: "/hello/:name",
    status: 200,
    clientAddress: "203.0.113.7",
  });
});

test("cron 觸發會執行對應的 job，沒有對應的就失敗", async () => {
  expect((await trigger("0 0 * * *")).outcome).toBe("ok");
  await waitFor(/送出每日報表/);
  expect((await trigger("1 2 3 4 *")).outcome).toBe("exception");
});

test("每個 job 都有對應的 cron 觸發", async () => {
  const { triggers } = Bun.JSONC.parse(await Bun.file(config).text()) as {
    triggers: { crons: string[] };
  };
  const { jobs } = await basicService({ env: {}, logger: console });
  expect(new Set(triggers.crons)).toEqual(new Set(jobs.map((job) => job.cron)));
  // Workers 只有 UTC。
  expect(jobs.filter((job) => (job.timezone ?? "UTC") !== "UTC")).toEqual([]);
});
