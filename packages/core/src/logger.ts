/** console 符合這個 interface，可以直接使用。 */
export interface Logger {
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}

export interface JsonLoggerOptions {
  /** 接收每一行輸出。預設依等級寫到 console。 */
  write?: (line: string, level: keyof Logger) => void;
}

/** 每筆 log 輸出一行 JSON，方便 log 收集系統處理。 */
export function createJsonLogger({
  write = (line, level) => console[level](line),
}: JsonLoggerOptions = {}): Logger {
  const log = (level: keyof Logger, message: string, fields?: Record<string, unknown>) => {
    const base = { level, time: new Date().toISOString(), message };
    let line: string;
    try {
      // base 放後面，fields 不能蓋掉它。
      line = JSON.stringify({ ...fields, ...base }, serialize);
    } catch {
      // 寫 log 不可以讓呼叫端失敗。
      line = JSON.stringify({ ...base, logError: "欄位無法序列化" });
    }
    write(line, level);
  };
  return {
    info: (message, fields) => log("info", message, fields),
    warn: (message, fields) => log("warn", message, fields),
    error: (message, fields) => log("error", message, fields),
  };
}

// Error 的屬性大多不可列舉，直接序列化會變成空物件。
function serialize(_key: string, value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (!(value instanceof Error)) return value;
  const { name, message, stack, cause } = value;
  const errors = value instanceof AggregateError ? value.errors : undefined;
  return { name, message, stack, cause, errors };
}
