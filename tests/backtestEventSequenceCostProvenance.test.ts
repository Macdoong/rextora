import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runAndSaveBacktest } from "../src/lib/rextora/backtest/backtestRunner";
import { getSavedBacktest } from "../src/lib/rextora/backtest/backtestStore";
import {
  eligibilityInputFromReport,
  evaluateBacktestEligibility,
} from "../src/lib/rextora/backtest/backtestEligibility";
import { normalizeCostAssumptions } from "../src/lib/rextora/backtest/costAssumptions";
import { createStrategy, ensureStrategyStore } from "../src/lib/rextora/strategy/strategyStore";
import { buildPatternSearchDefinition } from "../src/lib/rextora/strategySearch/patternEventSequence";
import { ORDER_BLOCK_BASE_PARAMS } from "../src/lib/rextora/strategySearch/patternSearchSpaces";
import { installIsolatedStrategyStore } from "./helpers/isolatedStrategyStore";

const isolated = installIsolatedStrategyStore();
const previousDataRoot = process.env.REXTORA_DATA_DIR;
const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-es-provenance-"));
const intervalMs = 15 * 60 * 1000;
const fromOpenTime = Date.UTC(2026, 0, 1);
let strategyId = "";

beforeAll(() => {
  process.env.REXTORA_DATA_DIR = dataRoot;
  ensureStrategyStore();
  const definition = buildPatternSearchDefinition({
    candidateId: "pending",
    strategyName: "event-sequence cost provenance fixture",
    timeframe: "15m",
    params: { ...ORDER_BLOCK_BASE_PARAMS, minImpulseAtrMult: 1.7 },
    family: "order_block",
  });
  if (!definition?.eventSequence) throw new Error("valid event-sequence fixture was not built");
  strategyId = createStrategy({
    name: "event-sequence cost provenance fixture",
    strategyType: "condition_builder",
    definition,
  }).id;
});

afterAll(() => {
  isolated.cleanup();
  fs.rmSync(dataRoot, { recursive: true, force: true });
  if (previousDataRoot === undefined) delete process.env.REXTORA_DATA_DIR;
  else process.env.REXTORA_DATA_DIR = previousDataRoot;
});

describe("event-sequence Backtest cost provenance", () => {
  it("persists the model actually selected by the canonical runner", async () => {
    const result = await runAndSaveBacktest({
      strategyId,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      fromOpenTime,
      toOpenTime: fromOpenTime + intervalMs * 249,
      balance: 10_000,
      feeRate: 0.0004,
      slippageRate: 0.0002,
      fundingRate: 0,
      applyFunding: false,
      applySpread: false,
      spreadRate: 0,
      costStressMultipliers: [1],
      costGuardK: 3,
      costAssumptions: normalizeCostAssumptions({
        feeRate: 0.0004,
        slippageRate: 0.0002,
        fundingRate: 0,
        applyFunding: false,
        spreadRate: 0,
        applySpread: false,
      }),
      dataMode: "synthetic-test",
    });

    expect(result.saved.report.costAssumptions?.slippage.modelVersion).toBe(
      "execution_price_v1",
    );
    expect(result.saved.report.slippageModelVersion).toBe("execution_price_v1");
    expect(result.saved.report.tradeCount).toBe(0);
    expect(result.saved.resultHash).toMatch(/^[a-f0-9]{16}$/);
    const reloaded = getSavedBacktest(result.saved.id);
    expect(reloaded?.report.slippageModelVersion).toBe("execution_price_v1");
    expect(reloaded?.report.costAssumptions?.slippage.modelVersion).toBe(
      "execution_price_v1",
    );
    expect(reloaded?.resultHash).toBe(result.saved.resultHash);
    const eligibility = evaluateBacktestEligibility(
      eligibilityInputFromReport(reloaded!.report, reloaded!.status),
    );
    expect(eligibility.reasons.map((reason) => reason.code)).not.toContain(
      "legacy_slippage_model",
    );
    expect(eligibility.eligible).toBe(false);
  });
});
