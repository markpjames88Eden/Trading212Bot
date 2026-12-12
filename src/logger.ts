import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

export interface Logger {
  info(msg: string): void;
  warn(msg: string): void;
  error(msg: string): void;
}

export function createLogger(file: string): Logger {
  mkdirSync(dirname(file), { recursive: true });
  const write = (level: string, msg: string) => {
    const line = `${new Date().toISOString()} ${level.padEnd(5)} ${msg}`;
    (level === "ERROR" ? console.error : console.log)(line);
    appendFileSync(file, line + "\n");
  };
  return {
    info: (m) => write("INFO", m),
    warn: (m) => write("WARN", m),
    error: (m) => write("ERROR", m),
  };
}
