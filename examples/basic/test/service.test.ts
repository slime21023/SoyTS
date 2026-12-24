import { expect, test } from "bun:test";
import { createScheduler } from "@soyts/core/host";
import { basicService } from "../src/service.ts";

test("RUN_JOBS 決定要不要執行定時任務", async () => {
  const { jobs } = await basicService({ env: {}, logger: console });
  expect(jobs.map((job) => job.name)).toEqual(["每日報表"]);
  expect(() => createScheduler(jobs)).not.toThrow();

  const off = await basicService({ env: { RUN_JOBS: "false" }, logger: console });
  expect(off.jobs).toEqual([]);
});
