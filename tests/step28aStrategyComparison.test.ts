import { describe, expect, it } from "vitest";
import { compareStoredStrategies } from "../src/lib/rextora/strategy/strategyComparison";
import type { StoredStrategy } from "../src/lib/rextora/strategy/strategyTypes";
import type { SavedBacktestResult } from "../src/lib/rextora/backtest/backtestTypes";

const strategy = (id: string) => ({ id, name: id, strategyHash: `hash-${id}`, locked: false }) as StoredStrategy;
function run(id: string): SavedBacktestResult {
  return {
    id: `bt_${id}`, createdAt: "2026-01-01T00:00:00.000Z", status: "completed", strategyHash: `hash-${id}`,
    engineVersion: "fixture-engine", dataVersion: "fixture-data", sourceType: "user_backtest_run",
    config: { strategyId: id, symbols: ["BTCUSDT"], timeframe: "15m", dataMode: "synthetic-test",
      balance: 1000, feeRate: 0.001, slippageRate: 0.001, fundingRate: 0, applyFunding: false,
      spreadRate: 0, applySpread: false, costStressMultipliers: [1], costGuardK: 1,
      costAssumptions: { version: "fixture" } },
    report: { strategyId: id, strategyHash: `hash-${id}`, dataSource: "synthetic-test",
      requestedFrom: "2026-01-01", requestedTo: "2026-02-01", actualFirstCandleTime: "2026-01-01",
      actualLastCandleTime: "2026-02-01", candleCount: 100, processedCandleCount: 100,
      totalReturn: 0.1, mdd: -0.2, tradeCount: 10, winRate: 0.5, profitFactor: 1.5,
      averageTrade: 0.01, feeTotal: 1, fundingTotal: 0, slippageTotal: 2 }, trades: [],
  } as unknown as SavedBacktestResult;
}

describe("strategy comparison provenance", () => {
  it("compares matching recorded assumptions without inventing an equity curve", () => {
    const result = compareStoredStrategies([strategy("a"), strategy("b")], [run("a"), run("b")]);
    expect(result.comparisonStatus).toBe("compatible");
    expect(result.scatter).toHaveLength(2);
    expect(result.rows[0]).toMatchObject({ netReturn: 0.1, profitFactor: 1.5, equitySeries: null, drawdownSeries: null });
  });
  it.each(["period", "cost", "symbol", "engine", "data"])("does not overlay mismatched %s", (kind) => {
    const b = run("b");
    if (kind === "period") b.report.requestedTo = "2026-03-01";
    if (kind === "cost") b.config.feeRate = 0.002;
    if (kind === "symbol") b.config.symbols = ["ETHUSDT"];
    if (kind === "engine") b.engineVersion = "other";
    if (kind === "data") b.dataVersion = "other";
    const result = compareStoredStrategies([strategy("a"), strategy("b")], [run("a"), b]);
    expect(result.comparisonStatus).toBe("incompatible");
    expect(result.scatter).toEqual([]);
    expect(result.rows[1].netReturn).toBe(0.1);
  });
  it("keeps missing provenance unknown and rejects stale strategy revisions", () => {
    const b = run("b");
    delete b.dataVersion;
    expect(compareStoredStrategies([strategy("a"), strategy("b")], [run("a"), b]).comparisonStatus).toBe("unknown");
    b.strategyHash = "old";
    expect(compareStoredStrategies([strategy("b")], [b]).rows[0]).toMatchObject({ netReturn: null, runId: null });
  });
  it("does not mistake the runner's source-name fallback for a dataset version", () => {
    const a = run("a");
    a.dataVersion = a.report.dataSource;
    expect(compareStoredStrategies([strategy("a"), strategy("b")], [a, run("b")]).comparisonStatus).toBe("unknown");
  });
  it("rejects conflicting recorded strategy hashes", () => {
    const a = run("a");
    a.report.strategyHash = "other";
    expect(compareStoredStrategies([strategy("a")], [a]).rows[0].runId).toBeNull();
  });
  it("does not promote failed or research-evaluation runs to user results", () => {
    const failed = run("a"); failed.status = "failed";
    const research = run("a"); research.sourceType = "research_evaluation";
    expect(compareStoredStrategies([strategy("a")], [failed, research]).rows[0].netReturn).toBeNull();
  });
});
