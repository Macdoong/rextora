import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach } from "vitest";
import { describe, expect, it } from "vitest";
import {
  STRATEGY_SEARCH_RANKING_DEFINITIONS,
  STRATEGY_SEARCH_RANKING_OBJECTIVES,
  compareStrategySearchRankingValues,
  deriveStrategySearchRankingValue,
  hasComparableRankingCompatibilityGroups,
  isStrategySearchRankingObjective,
} from "../src/lib/rextora/strategySearch/rankingObjective";
import {
  getJobExecutionProfile,
  saveJobExecutionProfile,
} from "../src/lib/rextora/strategySearch/jobExecutionProfile";

const tempRoots: string[] = [];

afterEach(() => {
  for (const root of tempRoots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function executionProfile(rankingObjective?: "balanced_composite" | "maximize_total_return") {
  return {
    version: 1 as const,
    balance: 10_000,
    baseCostConfig: {
      feeRate: 0,
      slippageRate: 0,
      fundingRate: 0,
      applyFunding: false,
      applySpread: false,
      spreadRate: 0,
    },
    passPolicy: { thresholds: {} },
    scoreWeights: {
      returnWeight: 1,
      mddWeight: 0.5,
      profitFactorWeight: 0.25,
      winRateWeight: 0.25,
      tradeAdequacyWeight: 0.25,
      negativeMonthWeight: 0.1,
      consistencyWeight: 0.1,
    },
    costStressScenarios: [],
    jitterConfig: {
      enabled: false,
      sampleCount: 1,
      mutationScale: 0.1,
      seed: 1,
      minimumPassRate: 1,
      maximumScoreDropRatio: 1,
      parameterRanges: [],
    },
    dataRef: { availableFrom: 0, availableTo: 1, source: "preloaded" as const },
    ...(rankingObjective ? { rankingObjective } : {}),
  };
}

describe("explicit Strategy Search ranking objective primitives", () => {
  it("exposes only objectives with a named metric, direction, and customer explanation", () => {
    expect(STRATEGY_SEARCH_RANKING_OBJECTIVES).toEqual([
      "balanced_composite",
      "maximize_total_return",
      "minimize_max_drawdown",
      "maximize_win_rate",
    ]);
    for (const objective of STRATEGY_SEARCH_RANKING_OBJECTIVES) {
      expect(STRATEGY_SEARCH_RANKING_DEFINITIONS[objective].labelKo).not.toBe("");
      expect(STRATEGY_SEARCH_RANKING_DEFINITIONS[objective].unitKo).not.toBe("");
      expect(STRATEGY_SEARCH_RANKING_DEFINITIONS[objective].metricKey).not.toBe("");
    }
    expect(isStrategySearchRankingObjective("maximize_total_return")).toBe(true);
    expect(isStrategySearchRankingObjective("max_sharpe")).toBe(false);
    expect(isStrategySearchRankingObjective(null)).toBe(false);
  });

  it("ranks raw total return without the legacy composite score clamp", () => {
    const value = deriveStrategySearchRankingValue("maximize_total_return", [
      { totalReturn: 2.4, mdd: -0.2, winRate: 0.5 },
      { totalReturn: 2.8, mdd: -0.3, winRate: 0.6 },
    ]);
    expect(value).toBeCloseTo(2.6);
    expect(compareStrategySearchRankingValues("maximize_total_return", 2.6, 2)).toBeLessThan(0);
  });

  it("minimizes absolute drawdown while respecting the engine's negative MDD convention", () => {
    expect(deriveStrategySearchRankingValue("minimize_max_drawdown", [
      { mdd: -0.1 },
      { mdd: -0.3 },
    ])).toBeCloseTo(0.2);
    expect(compareStrategySearchRankingValues("minimize_max_drawdown", 0.1, 0.2)).toBeLessThan(0);
    expect(deriveStrategySearchRankingValue("minimize_max_drawdown", [{ mdd: 0.1 }])).toBeNull();
  });

  it("uses the mean required-window win rate and excludes explicitly optional windows", () => {
    expect(deriveStrategySearchRankingValue("maximize_win_rate", [
      { requiredForPass: true, winRate: 0.4 },
      { requiredForPass: null, winRate: 0.6 },
      { requiredForPass: false, winRate: 1 },
    ])).toBeCloseTo(0.5);
    expect(compareStrategySearchRankingValues("maximize_win_rate", 0.6, 0.5)).toBeLessThan(0);
  });

  it("refuses partial, empty, non-finite, and out-of-domain required evidence", () => {
    expect(deriveStrategySearchRankingValue("maximize_total_return", [])).toBeNull();
    expect(deriveStrategySearchRankingValue("maximize_total_return", [
      { totalReturn: 0.2 },
      { totalReturn: Number.NaN },
    ])).toBeNull();
    expect(deriveStrategySearchRankingValue("maximize_win_rate", [{ winRate: 1.01 }])).toBeNull();
    expect(deriveStrategySearchRankingValue("maximize_win_rate", [
      { winRate: 0.8 },
      { requiredForPass: true },
    ])).toBeNull();
  });

  it("places missing rank values after finite values for either direction", () => {
    expect(compareStrategySearchRankingValues("maximize_total_return", null, 0)).toBeGreaterThan(0);
    expect(compareStrategySearchRankingValues("minimize_max_drawdown", 0, null)).toBeLessThan(0);
    expect(compareStrategySearchRankingValues("maximize_total_return", null, null)).toBe(0);
  });

  it("allows a global explicit-objective rank only for one verified execution group", () => {
    expect(hasComparableRankingCompatibilityGroups("maximize_total_return", [
      "safe_execution_price_v1",
      "safe_execution_price_v1",
    ])).toBe(true);
    expect(hasComparableRankingCompatibilityGroups("maximize_total_return", [
      "safe_execution_price_v1",
      "event_sequence_v1",
    ])).toBe(false);
    expect(hasComparableRankingCompatibilityGroups("maximize_total_return", [null])).toBe(false);
    expect(hasComparableRankingCompatibilityGroups("maximize_total_return", [])).toBe(false);
    expect(hasComparableRankingCompatibilityGroups("balanced_composite", [null, "legacy"])).toBe(true);
  });

  it("persists a non-default objective in the execution profile while keeping historical default shape", () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-ranking-profile-"));
    tempRoots.push(rootDir);
    const rankJobId = "search_00000000-0000-4000-8000-000000000001";
    const balancedJobId = "search_00000000-0000-4000-8000-000000000002";
    saveJobExecutionProfile(rankJobId, executionProfile("maximize_total_return"), { rootDir });
    expect(getJobExecutionProfile(rankJobId, { rootDir })?.rankingObjective)
      .toBe("maximize_total_return");

    saveJobExecutionProfile(balancedJobId, executionProfile("balanced_composite"), { rootDir });
    expect(getJobExecutionProfile(balancedJobId, { rootDir }))
      .not.toHaveProperty("rankingObjective");
  });

  it("rejects a corrupt persisted objective instead of silently falling back to balanced", () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-ranking-profile-corrupt-"));
    tempRoots.push(rootDir);
    fs.mkdirSync(path.join(rootDir, "jobs"), { recursive: true });
    const rankJobId = "search_00000000-0000-4000-8000-000000000003";
    fs.writeFileSync(path.join(rootDir, "jobs", `${rankJobId}.execution.json`), JSON.stringify({
      ...executionProfile(),
      rankingObjective: "maximize_sharpe",
    }));

    expect(() => getJobExecutionProfile(rankJobId, { rootDir }))
      .toThrow(/invalid ranking objective/);
  });
});
