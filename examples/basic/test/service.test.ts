import { expect, test } from "bun:test";
import { createScheduler } from "@soyts/core/host";
import { basicService } from "../src/service.ts";

test("RUN_JOBS decides whether jobs run", async () => {
  const { jobs } = await basicService({ env: {}, logger: console });
  expect(jobs.map((job) => job.name)).toEqual(["daily-report"]);
  expect(() => createScheduler(jobs)).not.toThrow();

  const off = await basicService({ env: { RUN_JOBS: "false" }, logger: console });
  expect(off.jobs).toEqual([]);
});
