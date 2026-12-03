import { describe, expect, it } from "vitest";
import {
  evidenceFromLinkedBacktests,
  evidenceFromResearchSummary,
  type LinkedBacktestEvidenceInput,
} from "../src/lib/rextora/agent/v2/research/researchEvidence";
import type { ResearchResultsSummary } from "../src/lib/rextora/strategySearch/researchResultsSummary";

const summary = {
  jobId: "search-evidence-linkage",
  top10: [{
    iteration: 3,
    paramsHash: "candidate-params-hash",
    symbol: "BTCUSDT",
    timeframe: "15m",
    patternStack: "fvg",
    netReturn: 0.1,
    maxDrawdown: -0.05,
    tradeCount: 24,
    profitFactor: 1.2,
    totalCost: 0.01,
    rankingCompatibilityGroup: "safe_execution_price_v1",
    finalRecommendable: false,
    primaryWeakness: "검토 필요",
  }],
} as unknown as ResearchResultsSummary;

function backtest(overrides: Partial<LinkedBacktestEvidenceInput> = {}): LinkedBacktestEvidenceInput {
  return {
    runId: "saved-backtest-1",
    iteration: 3,
    paramsHash: "candidate-params-hash",
    createdAt: "2026-10-18T00:00:00.000Z",
    status: "completed",
    totalReturn: 0.08,
    mdd: -0.04,
    tradeCount: 20,
    profitFactor: 1.1,
    totalCostUsdt: 0.02,
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    ...overrides,
  };
}

describe("persisted Backtest research evidence linkage", () => {
  const candidates = evidenceFromResearchSummary(summary);

  it("links only a completed Backtest with the exact candidate parameter hash", () => {
    const [evidence] = evidenceFromLinkedBacktests(candidates, [backtest()]);

    expect(evidence).toMatchObject({
      kind: "backtest",
      sourceId: "saved-backtest-1",
      verified: true,
      rankingCompatibilityGroup: "safe_execution_price_v1",
      relatedEvidenceId: candidates[0].evidenceId,
      configuration: { parametersHash: "candidate-params-hash" },
      metrics: { totalReturn: 0.08, mdd: -0.04 },
    });
  });

  it("rejects a Backtest whose parameter hash differs from the candidate", () => {
    expect(evidenceFromLinkedBacktests(candidates, [backtest({ paramsHash: "different-params-hash" })])).toEqual([]);
  });

  it("does not classify non-completed Backtests as verified evidence", () => {
    expect(evidenceFromLinkedBacktests(candidates, [backtest({ status: "running" })])).toEqual([]);
  });
});
