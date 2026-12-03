import fs from "node:fs";
import path from "node:path";
import { rextoraDataRoot } from "../storage/runtimePaths";

/** Durable count of real exchange-order adapter entries. Paper execution must leave this empty. */
export function exchangeOrderAttemptLedgerFile(): string {
  return path.join(rextoraDataRoot(), "exchange-order-attempts.jsonl");
}

export function noteExchangeOrderAttempt(source: string): void {
  const file = exchangeOrderAttemptLedgerFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), source })}\n`, "utf8");
}

export function readExchangeOrderAttempts(): Array<{ at?: string; source?: string }> {
  const file = exchangeOrderAttemptLedgerFile();
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .flatMap((line) => {
      try {
        const parsed = JSON.parse(line) as { at?: string; source?: string };
        return parsed && typeof parsed === "object" ? [parsed] : [];
      } catch {
        return [{ source: "unreadable" }];
      }
    });
}
