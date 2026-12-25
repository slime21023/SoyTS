import * as v from "valibot";

/** Environment variables are strings, so this converts them to integers. */
const integer = (fallback: number, max: number) =>
  v.pipe(
    v.optional(v.string(), String(fallback)),
    v.transform(Number),
    v.integer(),
    v.minValue(0),
    v.maxValue(max),
  );

export const ConfigSchema = v.object({
  PORT: integer(3000, 65_535),
  /** Address to listen on. Defaults to all interfaces. */
  HOST: v.optional(v.string()),
  GREETING: v.optional(v.string(), "hello"),
  /** With several replicas, set this to false in all but one, so that jobs run once. */
  RUN_JOBS: v.pipe(
    v.optional(v.picklist(["true", "false"]), "true"),
    v.transform((value) => value === "true"),
  ),
  SHUTDOWN_DELAY_MS: integer(0, 60_000),
});

export type Config = v.InferOutput<typeof ConfigSchema>;
