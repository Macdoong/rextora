import { describe, expect, it } from "vitest";
import {
  buildRiskConcentrationEvidence,
  RISK_CONCENTRATION_EVIDENCE_VERSION,
  RISK_CONCENTRATION_MAX_MONTH_SHARE,
} from "../src/lib/rextora/strategySearch/riskConcentrationEvidence";

const candles = [{
  openTime: Date.UTC(2024, 0, 1),
  closeTime: Date.UTC(2024, 0, 1, 23, 59),
  open: 100,
  high: 101,
  low: 99,
  close: 100,
  volume: 1,
}];

function rows(input: { first?: number; positiveCount?: number; positiveTotal?: number } = {}) {
  const first = input.first ?? 2023;
  const positiveCount = input.positiveCount ?? 6;
  const positiveTotal = input.positiveTotal ?? 60;
  return Array.from({ length: 12 }, (_, index) => ({
    month: `${first + Math.floor(index / 12)}-${String(index % 12 + 1).padStart(2, "0")}`,
    trades: 2,
    netPnlUsdt: index < positiveCount ? positiveTotal / positiveCount : -1,
  }));
}

function build(monthlyReturns = rows()) {
  return buildRiskConcentrationEvidence({
    candles,
    monthlyReturns,
    candidateId: "candidate-1",
    paramsHash: "params-hash-1",
    symbol: "BTCUSDT",
    timeframe: "1d",
    windowId: "window-1",
    requestedFrom: Date.UTC(2023, 0, 1),
    requestedTo: Date.UTC(2024, 0, 1),
    engineCostModel: "safe_execution_price_v1",
  });
}

describe("canonical monthly PnL concentration evidence", () => {
  it("uses canonical monthly net PnL directly and records source identity", () => {
    const evidence = build();
    expect(evidence).toMatchObject({
      version: RISK_CONCENTRATION_EVIDENCE_VERSION,
      source: "canonical_backtest_monthly_returns_netPnlUsdt",
      activeMonthCount: 12,
      positiveMonthCount: 6,
      positiveNetPnlUsdt: 60,
      candidateId: "candidate-1",
      paramsHash: "params-hash-1",
      symbol: "BTCUSDT",
      windowId: "window-1",
      engineCostModel: "safe_execution_price_v1",
    });
    expect(evidence?.candleSha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it("flags concentration only above the explicit 50% largest-positive-month screen", () => {
    const concentratedRows = rows({ positiveCount: 6, positiveTotal: 60 }).map((row, index) => ({
      ...row,
      netPnlUsdt: index === 0 ? 40 : index < 6 ? 4 : -1,
    }));
    const concentrated = build(concentratedRows);
    expect(concentrated?.largestPositiveMonthShare).toBeCloseTo(40 / 60);
    expect(concentrated?.status).toBe("concentrated");

    const within = build(rows({ positiveCount: 6, positiveTotal: 60 }));
    expect(within?.largestPositiveMonthShare).toBeCloseTo(1 / 6);
    expect(within?.status).toBe("within_screen");
    expect(RISK_CONCENTRATION_MAX_MONTH_SHARE).toBe(0.5);
  });

  it("requires 12 active months and six positive months before screening", () => {
    expect(build(rows().slice(0, 11))?.status).toBe("insufficient_evidence");
    expect(build(rows({ positiveCount: 5 }))?.status).toBe("insufficient_evidence");
  });

  it("fails closed on missing, duplicate, non-finite, or invalid monthly source rows", () => {
    expect(build([{ month: "2024-01", trades: 1 }])).toBeNull();
    expect(build([{ month: "2024-01", trades: 1, netPnlUsdt: Number.NaN }])).toBeNull();
    expect(build([
      { month: "2024-01", trades: 1, netPnlUsdt: 1 },
      { month: "2024-01", trades: 1, netPnlUsdt: 1 },
    ])).toBeNull();
    expect(build([{ month: "2024-13", trades: 1, netPnlUsdt: 1 }])).toBeNull();
    expect(build(Array.from({ length: 12 }, (_, index) => ({
      month: `2024-${String(index + 1).padStart(2, "0")}`,
      trades: 1,
      netPnlUsdt: 1e308,
    })))).toBeNull();
  });
});
