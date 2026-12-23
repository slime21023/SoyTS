import * as v from "valibot";

export const ConfigSchema = v.object({
  PORT: v.pipe(
    v.optional(v.string(), "3000"),
    v.transform(Number),
    v.integer(),
    v.minValue(0),
    v.maxValue(65_535),
  ),
  GREETING: v.optional(v.string(), "hello"),
});

export type Config = v.InferOutput<typeof ConfigSchema>;
