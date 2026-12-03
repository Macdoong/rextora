import fs from "node:fs";
import path from "node:path";
import { paperSessionsRootDefault } from "../storage/runtimePaths";

const NONTERMINAL = new Set([
  "pending_approval",
  "ready",
  "active",
  "paused",
  "risk_halted",
]);

/**
 * Protect a strategy's canonical identity while a Paper session still owns it.
 * This low-level reader intentionally does not import paperSessionStore, which
 * imports strategyStore; keeping it separate avoids a circular dependency.
 * Corrupt or incomplete matching session records fail closed.
 */
export function hasNonterminalPaperSessionForStrategy(
  strategyId: string,
): boolean {
  const root = path.resolve(
    process.env.REXTORA_PAPER_SESSIONS_DIR ?? paperSessionsRootDefault(),
  );
  const indexPath = path.join(root, "index.json");
  if (!fs.existsSync(indexPath)) return false;

  let sessions: unknown;
  try {
    const parsed = JSON.parse(fs.readFileSync(indexPath, "utf8")) as {
      sessions?: unknown;
    };
    sessions = parsed.sessions;
  } catch {
    throw new Error("Paper session index is unreadable; strategy mutation is blocked.");
  }
  if (!Array.isArray(sessions)) {
    throw new Error("Paper session index is invalid; strategy mutation is blocked.");
  }

  for (const row of sessions) {
    if (
      !row ||
      typeof row !== "object" ||
      (row as Record<string, unknown>).strategyId !== strategyId
    ) {
      continue;
    }
    const indexRow = row as Record<string, unknown>;
    if (!NONTERMINAL.has(String(indexRow.status))) continue;
    const id = indexRow.id;
    if (typeof id !== "string" || !/^paper_[A-Za-z0-9_-]+$/.test(id)) {
      throw new Error("Paper session index has an invalid active identity; strategy mutation is blocked.");
    }
    let record: Record<string, unknown>;
    try {
      record = JSON.parse(
        fs.readFileSync(path.join(root, `${id}.json`), "utf8"),
      ) as Record<string, unknown>;
    } catch {
      throw new Error("Paper session record is unavailable; strategy mutation is blocked.");
    }
    if (
      record.id !== id ||
      record.strategyId !== strategyId ||
      record.status !== indexRow.status ||
      !NONTERMINAL.has(String(record.status))
    ) {
      throw new Error("Paper session identity is inconsistent; strategy mutation is blocked.");
    }
    return true;
  }
  return false;
}
