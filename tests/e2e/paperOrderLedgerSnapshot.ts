import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export type PaperOrderLedgerSnapshot = {
  exists: boolean;
  sha256: string | null;
};

/** Snapshot the isolated Paper ledger so shared E2E state is safe to reuse. */
export function snapshotPaperOrderLedger(dataRoot: string): PaperOrderLedgerSnapshot {
  const file = path.join(dataRoot, "orders.json");
  if (!fs.existsSync(file)) return { exists: false, sha256: null };
  return {
    exists: true,
    sha256: createHash("sha256").update(fs.readFileSync(file)).digest("hex"),
  };
}
