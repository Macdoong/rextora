import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { executePaperEntryFromSignal } from "../src/lib/rextora/execution/safePaperExecution";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";
import {
  activatePaperSession,
  preparePaperSession,
  stopPaperSession,
} from "../src/lib/rextora/paper/paperSessionStore";
import { createStrategy, ensureStrategyStore } from "../src/lib/rextora/strategy/strategyStore";
import { installIsolatedStrategyStore } from "./helpers/isolatedStrategyStore";
import type { SafeV44SignalResult } from "../src/lib/rextora/signal/safeV44SignalEngine";
import type { RiskEngineResult } from "../src/lib/rextora/risk/safeV44RiskEngine";

describe("Paper stop-time execution fence", () => {
  let dataRoot = "";
  let paperRoot = "";
  let previousDataRoot: string | undefined;
  let previousPaperRoot: string | undefined;
  let cleanupStrategies: (() => void) | undefined;

  beforeEach(() => {
    cleanupStrategies?.();
    cleanupStrategies = installIsolatedStrategyStore().cleanup;
    ensureStrategyStore();
    dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-stop-fence-data-"));
    paperRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-stop-fence-sessions-"));
    previousDataRoot = process.env.REXTORA_DATA_DIR;
    previousPaperRoot = process.env.REXTORA_PAPER_SESSIONS_DIR;
    process.env.REXTORA_DATA_DIR = dataRoot;
    process.env.REXTORA_PAPER_SESSIONS_DIR = paperRoot;
    invalidateJsonStoreCache();
  });

  afterEach(() => {
    cleanupStrategies?.();
    cleanupStrategies = undefined;
    fs.rmSync(dataRoot, { recursive: true, force: true });
    fs.rmSync(paperRoot, { recursive: true, force: true });
    invalidateJsonStoreCache();
    if (previousDataRoot === undefined) delete process.env.REXTORA_DATA_DIR;
    else process.env.REXTORA_DATA_DIR = previousDataRoot;
    if (previousPaperRoot === undefined) delete process.env.REXTORA_PAPER_SESSIONS_DIR;
    else process.env.REXTORA_PAPER_SESSIONS_DIR = previousPaperRoot;
  });

  function validSignal(): SafeV44SignalResult {
    return {
      symbol: "BTCUSDT",
      side: "LONG",
      signalType: "trend_long",
      passed: true,
      score: 1,
      entryReason: "isolated stop-fence regression",
      rejectReason: null,
      indicators: { close: 100, barIndex: 10 } as SafeV44SignalResult["indicators"],
      paramsHash: "0123456789ab",
      cooldownActive: false,
      inRange: true,
    } as SafeV44SignalResult;
  }

  it("rejects a scan carrying a session id after that session has stopped", async () => {
    const strategy = createStrategy({ name: "Paper stop-fence fixture", strategyType: "safe_params" });
    const prepared = preparePaperSession({ strategyId: strategy.id }, { rootDir: paperRoot });
    const active = activatePaperSession(prepared.id, { rootDir: paperRoot });
    expect(active.status).toBe("active");
    expect(active.exchangeCalled).toBe(false);

    stopPaperSession(active.id, { rootDir: paperRoot });
    const result = await executePaperEntryFromSignal({
      signal: validSignal(),
      risk: {} as RiskEngineResult,
      strategyName: strategy.name,
      paramsHash: strategy.paramsHash,
      paperSessionId: active.id,
      paperStrategyId: strategy.id,
    });

    expect(result.ok).toBe(false);
    expect(result.message).toContain("활성 Paper 세션이 아니므로");
    expect(fs.existsSync(path.join(dataRoot, "orders.json"))).toBe(false);
    expect(fs.existsSync(path.join(dataRoot, "positions.json"))).toBe(false);
  });

  it("does not allow a legacy no-session scan to create Paper execution records", async () => {
    const strategy = createStrategy({ name: "Paper no-session fixture", strategyType: "safe_params" });
    const result = await executePaperEntryFromSignal({
      signal: validSignal(),
      risk: {} as RiskEngineResult,
      strategyName: strategy.name,
      paramsHash: strategy.paramsHash,
      paperStrategyId: strategy.id,
    });

    expect(result.ok).toBe(false);
    expect(fs.existsSync(path.join(dataRoot, "orders.json"))).toBe(false);
    expect(fs.existsSync(path.join(dataRoot, "positions.json"))).toBe(false);
  });
});
