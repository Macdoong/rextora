import fs from "node:fs";
import path from "node:path";
import { rextoraDataRoot } from "../storage/runtimePaths";

/** Durable count/audit trail of real exchange-order adapter entries. Paper execution must leave this empty. */
export type ExchangeOrderAttemptMetadata = {
  event?: "protection_intent_authorized" | "protection_leg_submitting" | "protection_leg_result" | "protection_recovery";
  sessionId?: string;
  authorizationReference?: string;
  actionId?: string;
  protectionRevision?: number;
  symbol?: string;
  positionSide?: string;
  leg?: "TP" | "SL";
  clientAlgoId?: string;
  exchangeAlgoId?: number | null;
  triggerPrice?: number;
  triggerPriceType?: "MARK_PRICE";
  status?: string;
};

export function exchangeOrderAttemptLedgerFile(): string {
  return path.join(rextoraDataRoot(), "exchange-order-attempts.jsonl");
}

export function noteExchangeOrderAttempt(source: string, metadata?: ExchangeOrderAttemptMetadata): void {
  const file = exchangeOrderAttemptLedgerFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), source, ...(metadata ? { metadata } : {}) })}\n`, "utf8");
}

export function readExchangeOrderAttempts(): Array<{ at?: string; source?: string; metadata?: ExchangeOrderAttemptMetadata }> {
  const file = exchangeOrderAttemptLedgerFile();
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .flatMap((line) => {
      try {
        const parsed = JSON.parse(line) as { at?: string; source?: string; metadata?: ExchangeOrderAttemptMetadata };
        return parsed && typeof parsed === "object" ? [parsed] : [];
      } catch {
        return [{ source: "unreadable" }];
      }
    });
}
