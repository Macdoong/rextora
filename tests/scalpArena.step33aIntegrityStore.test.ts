import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  appendMarketIntegrityDiagnostics,
  listMarketRecoveryJobs,
  marketIntegrityStoragePath,
  recordMarketRecoveryJob,
} from "../src/lib/rextora/scalpArena/marketIntegrityStore";

describe("STEP 33-A durable market recovery metadata", () => {
  let root = "";
  let previous: string | undefined;
  beforeEach(() => {
    previous = process.env.REXTORA_DATA_DIR;
    root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-step33a-integrity-"));
    process.env.REXTORA_DATA_DIR = root;
  });
  afterEach(() => {
    if (previous === undefined) delete process.env.REXTORA_DATA_DIR;
    else process.env.REXTORA_DATA_DIR = previous;
    if (root) fs.rmSync(root, { recursive: true, force: true });
  });

  it("persists pending retry eligibility and terminal recovery status across reads", () => {
    const pending = recordMarketRecoveryJob({
      symbol: "BTCUSDT", fromId: 101, toId: 103, lastContiguousId: 100, detectedAt: Date.now(),
      feedGeneration: "binance-market-4", attempts: 1, status: "pending", retryAt: Date.now() + 30_000,
      lastError: "binance_rate_limited", completedAt: null,
    });
    expect(listMarketRecoveryJobs()).toContainEqual(expect.objectContaining({ id: "BTCUSDT:101-103", status: "pending", attempts: 1, retryAt: pending.retryAt }));
    recordMarketRecoveryJob({ ...pending, status: "unrecoverable", attempts: 2, retryAt: null, lastError: "recovery_attempts_exhausted", completedAt: Date.now() });
    expect(listMarketRecoveryJobs()).toContainEqual(expect.objectContaining({ id: pending.id, status: "unrecoverable", attempts: 2, retryAt: null }));
    expect(marketIntegrityStoragePath()).toBe(path.join(root, "scalp-arena-research", "runtime", "market-integrity.json"));
  });

  it("deduplicates repeated bounded event-diagnostic flushes", async () => {
    const row = { at: 1_800_000_000_000, kind: "duplicate" as const, symbol: "ETHUSDT", aggregateTradeId: 42, feedGeneration: "g1" };
    appendMarketIntegrityDiagnostics([row, row]);
    appendMarketIntegrityDiagnostics([row]);
    const { readMarketIntegrityState } = await import("../src/lib/rextora/scalpArena/marketIntegrityStore");
    expect(readMarketIntegrityState().diagnostics).toHaveLength(1);
    expect(readMarketIntegrityState().diagnostics[0]).toMatchObject({ symbol: "ETHUSDT", aggregateTradeId: 42, kind: "duplicate" });
  });
});
