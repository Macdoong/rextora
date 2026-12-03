import type { OhlcvCandle } from "../data/ohlcvTypes";
import { hashCandleInput } from "./jobDataEvidence";
import { RISK_CONCENTRATION_MIN_ACTIVE_MONTHS } from "./riskConcentrationFeasibility";
export { RISK_CONCENTRATION_MIN_ACTIVE_MONTHS } from "./riskConcentrationFeasibility";

/** Descriptive calendar-month profit contribution screen, not a statistical test. */
export const RISK_CONCENTRATION_EVIDENCE_VERSION = "monthly_profit_concentration_v1" as const;
export const RISK_CONCENTRATION_MIN_POSITIVE_MONTHS = 6;
export const RISK_CONCENTRATION_MAX_MONTH_SHARE = 0.5;

export interface MonthlyPnlSourceRow {
  month: string;
  trades: number;
  netPnlUsdt?: number;
}

export interface RiskConcentrationEvidence {
  version: typeof RISK_CONCENTRATION_EVIDENCE_VERSION;
  candleSha256: string;
  candidateId: string;
  paramsHash: string;
  symbol: string;
  timeframe: string;
  windowId: string;
  requestedFrom: number;
  requestedTo: number;
  engineCostModel:
    | "safe_execution_price_v1"
    | "event_sequence_execution_price_v1"
    | "event_sequence_ledger_v0";
  source: "canonical_backtest_monthly_returns_netPnlUsdt";
  activeMonthCount: number;
  positiveMonthCount: number;
  positiveNetPnlUsdt: number;
  largestPositiveMonthNetPnlUsdt: number;
  largestPositiveMonthShare: number | null;
  status: "insufficient_evidence" | "concentrated" | "within_screen";
  months: Array<{ month: string; trades: number; netPnlUsdt: number }>;
}

/**
 * Reuses the canonical Backtest's monthly net PnL output. This utility never
 * recalculates trade or monthly profit; missing/noncanonical values fail closed.
 */
export function buildRiskConcentrationEvidence(input: {
  candles: readonly OhlcvCandle[];
  monthlyReturns: readonly MonthlyPnlSourceRow[];
  candidateId: string;
  paramsHash: string;
  symbol: string;
  timeframe: string;
  windowId: string;
  requestedFrom: number;
  requestedTo: number;
  engineCostModel: RiskConcentrationEvidence["engineCostModel"];
}): RiskConcentrationEvidence | null {
  const months: RiskConcentrationEvidence["months"] = [];
  const seenMonths = new Set<string>();
  for (const row of input.monthlyReturns) {
    if (
      !/^\d{4}-(0[1-9]|1[0-2])$/.test(row.month) ||
      seenMonths.has(row.month) ||
      !Number.isSafeInteger(row.trades) || row.trades < 1 ||
      typeof row.netPnlUsdt !== "number" || !Number.isFinite(row.netPnlUsdt)
    ) return null;
    seenMonths.add(row.month);
    months.push({ month: row.month, trades: row.trades, netPnlUsdt: row.netPnlUsdt });
  }
  months.sort((left, right) => left.month.localeCompare(right.month));
  const positiveMonths = months.filter((row) => row.netPnlUsdt > 0);
  const positiveNetPnlUsdt = positiveMonths.reduce((sum, row) => sum + row.netPnlUsdt, 0);
  if (!Number.isFinite(positiveNetPnlUsdt)) return null;
  const largestPositiveMonthNetPnlUsdt = positiveMonths.reduce(
    (largest, row) => Math.max(largest, row.netPnlUsdt),
    0,
  );
  const enoughSample = months.length >= RISK_CONCENTRATION_MIN_ACTIVE_MONTHS &&
    positiveMonths.length >= RISK_CONCENTRATION_MIN_POSITIVE_MONTHS &&
    positiveNetPnlUsdt > 0;
  const largestPositiveMonthShare = positiveNetPnlUsdt > 0
    ? largestPositiveMonthNetPnlUsdt / positiveNetPnlUsdt
    : null;
  return {
    version: RISK_CONCENTRATION_EVIDENCE_VERSION,
    candleSha256: hashCandleInput(input.candles),
    candidateId: input.candidateId,
    paramsHash: input.paramsHash,
    symbol: input.symbol,
    timeframe: input.timeframe,
    windowId: input.windowId,
    requestedFrom: input.requestedFrom,
    requestedTo: input.requestedTo,
    engineCostModel: input.engineCostModel,
    source: "canonical_backtest_monthly_returns_netPnlUsdt",
    activeMonthCount: months.length,
    positiveMonthCount: positiveMonths.length,
    positiveNetPnlUsdt: Number(positiveNetPnlUsdt.toFixed(6)),
    largestPositiveMonthNetPnlUsdt: Number(largestPositiveMonthNetPnlUsdt.toFixed(6)),
    largestPositiveMonthShare: largestPositiveMonthShare == null
      ? null
      : Number(largestPositiveMonthShare.toFixed(8)),
    status: !enoughSample
      ? "insufficient_evidence"
      : largestPositiveMonthShare! > RISK_CONCENTRATION_MAX_MONTH_SHARE
        ? "concentrated"
        : "within_screen",
    months,
  };
}
