import * as v from "valibot";

/** 環境變數都是字串，這裡轉成整數。 */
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
  /** 監聽的位址，省略時接受所有介面。 */
  HOST: v.optional(v.string()),
  GREETING: v.optional(v.string(), "hello"),
  /** 多個副本時只讓一個執行定時任務，其他設成 false。 */
  RUN_JOBS: v.pipe(
    v.optional(v.picklist(["true", "false"]), "true"),
    v.transform((value) => value === "true"),
  ),
  SHUTDOWN_DELAY_MS: integer(0, 60_000),
});

export type Config = v.InferOutput<typeof ConfigSchema>;
