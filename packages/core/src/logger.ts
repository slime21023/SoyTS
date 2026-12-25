/** `console` satisfies this interface. */
export interface Logger {
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}

export interface JsonLoggerOptions {
  /** Receives each line. By default, it's written to the console method for its level. */
  write?: (line: string, level: keyof Logger) => void;
}

/** Writes each log entry as one line of JSON, for log collectors. */
export function createJsonLogger({
  write = (line, level) => console[level](line),
}: JsonLoggerOptions = {}): Logger {
  const log = (level: keyof Logger, message: string, fields?: Record<string, unknown>) => {
    const base = { level, time: new Date().toISOString(), message };
    let line: string;
    try {
      // `base` comes last so that `fields` can't replace it.
      line = JSON.stringify({ ...fields, ...base }, serialize);
    } catch {
      // Logging must never make the caller fail.
      line = JSON.stringify({ ...base, logError: "The fields can't be serialized" });
    }
    write(line, level);
  };
  return {
    info: (message, fields) => log("info", message, fields),
    warn: (message, fields) => log("warn", message, fields),
    error: (message, fields) => log("error", message, fields),
  };
}

// Most properties of an Error aren't enumerable, so serializing it directly gives an empty object.
function serialize(_key: string, value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (!(value instanceof Error)) return value;
  const { name, message, stack, cause } = value;
  const errors = value instanceof AggregateError ? value.errors : undefined;
  return { name, message, stack, cause, errors };
}
