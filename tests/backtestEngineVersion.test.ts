import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runAndSaveBacktest } from "../src/lib/rextora/backtest/backtestRunner";
import { BACKTEST_ENGINE_VERSION } from "../src/lib/rextora/backtest/backtestTypes";
import { createStrategy } from "../src/lib/rextora/strategy/strategyStore";
import { installIsolatedStrategyStore } from "./helpers/isolatedStrategyStore";

describe("Backtest engine version provenance", () => {
  let cleanupStrategies: (() => void) | undefined;
  let dataRoot = "";
  let previousDataRoot: string | undefined;

  beforeEach(() => {
    cleanupStrategies?.();
    cleanupStrategies = installIsolatedStrategyStore().cleanup;
    previousDataRoot = process.env.REXTORA_DATA_DIR;
    dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-backtest-engine-version-"));
    process.env.REXTORA_DATA_DIR = dataRoot;
  });

  afterEach(() => {
    cleanupStrategies?.();
    cleanupStrategies = undefined;
    fs.rmSync(dataRoot, { recursive: true, force: true });
    if (previousDataRoot === undefined) delete process.env.REXTORA_DATA_DIR;
    else process.env.REXTORA_DATA_DIR = previousDataRoot;
  });

  it("persists the current engine version on a simulation-only saved run", async () => {
    const strategy = createStrategy({
      name: "isolated engine-version fixture",
      strategyType: "safe_params",
      timeframe: "15m",
    });
    const fromOpenTime = Date.now() - 3 * 24 * 60 * 60 * 1000;
    const saved = await runAndSaveBacktest({
      strategyId: strategy.id,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      fromOpenTime,
      toOpenTime: Date.now(),
      balance: 10_000,
      feeRate: 0.0004,
      slippageRate: 0.0002,
      fundingRate: 0,
      applyFunding: false,
      applySpread: false,
      spreadRate: 0,
      costStressMultipliers: [1],
      costGuardK: 3,
      dataMode: "synthetic-test",
    });

    expect(saved.saved.status).toBe("completed");
    expect(saved.saved.engineVersion).toBe(BACKTEST_ENGINE_VERSION);
    expect(saved.saved.engineVersion).toBe("rextora-backtest-3");
    expect(fs.existsSync(dataRoot)).toBe(true);
  });
});
