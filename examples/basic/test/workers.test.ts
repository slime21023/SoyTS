import { afterAll, beforeAll, expect, test } from "bun:test";
import { join } from "node:path";
import { type RunningWorker, startWorker } from "@soyts/conformance/worker";
import { basicService } from "../src/service.ts";
import { echo } from "./echo.ts";

const config = join(import.meta.dir, "..", "wrangler.jsonc");
let worker: RunningWorker;

beforeAll(async () => {
  worker = await startWorker(config);
}, 60_000);

afterAll(() => worker?.stop());

const trigger = async (cron: string) => {
  const query = new URLSearchParams({ cron, format: "json" });
  const response = await fetch(new URL(`/cdn-cgi/local/scheduled?${query}`, worker.url));
  return (await response.json()) as { outcome: string };
};

test("the same app runs on Workers", async () => {
  const greeting = await fetch(new URL("/hello/soy", worker.url), {
    headers: { "cf-connecting-ip": "203.0.113.7" },
  });
  expect(await greeting.text()).toBe("hello, soy (1)");
  const id = greeting.headers.get("x-request-id");
  expect(id).toBeTruthy();

  const missing = await fetch(new URL("/nothing", worker.url));
  expect(missing.status).toBe(404);
  expect(missing.headers.get("content-type")).toBe("application/problem+json");

  const [line] = await worker.waitFor(new RegExp(`\\{.*"requestId":"${id}".*\\}`));
  expect(JSON.parse(line)).toMatchObject({
    route: "/hello/:name",
    status: 200,
    clientAddress: "203.0.113.7",
  });

  expect(await echo(worker.url, "hi")).toBe("hi");
});

test("a cron trigger runs the matching job and fails without one", async () => {
  expect((await trigger("0 0 * * *")).outcome).toBe("ok");
  await worker.waitFor(/Daily report sent/);
  expect((await trigger("1 2 3 4 *")).outcome).toBe("exception");
});

test("every job has a matching cron trigger", async () => {
  const { triggers } = Bun.JSONC.parse(await Bun.file(config).text()) as {
    triggers: { crons: string[] };
  };
  const { jobs } = await basicService({ env: {}, logger: console });
  expect(new Set(triggers.crons)).toEqual(new Set(jobs.map((job) => job.cron)));
  // Workers supports only UTC.
  expect(jobs.filter((job) => (job.timezone ?? "UTC") !== "UTC")).toEqual([]);
});
