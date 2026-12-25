import { roundMoney } from "./money";
import type { ArenaObservation, ClosedTrade, Judgment, Side } from "./types";

/**
 * Returns the trade's realized impact on account cash.
 * Trades closed by sessionEngine after ff57f067 store netPnl = gross - entryFee - exitFee - funding
 * (entryFee already included). Legacy pre-ff57f067 trades stored netPnl = gross - exitFee - funding,
 * so entryFee is subtracted only for those legacy records to avoid double-counting.
 */
export function accountNet(
  trade: Pick<ClosedTrade, "netPnl" | "entryFee"> & Partial<Pick<ClosedTrade, "grossPnl" | "exitFee" | "funding">>,
): number {
  if (
    typeof trade.grossPnl === "number" && Number.isFinite(trade.grossPnl) &&
    typeof trade.exitFee === "number" && Number.isFinite(trade.exitFee) &&
    typeof trade.funding === "number" && Number.isFinite(trade.funding)
  ) {
    const netIncludingEntry = roundMoney(trade.grossPnl - trade.entryFee - trade.exitFee - trade.funding);
    if (Math.abs(trade.netPnl - netIncludingEntry) < 1e-6) {
      return roundMoney(trade.netPnl);
    }
  }
  return roundMoney(trade.netPnl - trade.entryFee);
}

export function tradeFees(trade: Pick<ClosedTrade, "entryFee" | "exitFee">): number {
  return roundMoney(trade.entryFee + trade.exitFee);
}

export function positionNotional(trade: Pick<ClosedTrade, "notional" | "margin" | "leverage">): number | null {
  if (trade.notional != null && Number.isFinite(trade.notional)) return trade.notional;
  if (Number.isFinite(trade.margin) && Number.isFinite(trade.leverage)) return roundMoney(trade.margin * trade.leverage);
  return null;
}

export function holdMs(trade: Pick<ClosedTrade, "openedAt" | "closedAt">): number | null {
  if (!Number.isFinite(trade.openedAt) || !Number.isFinite(trade.closedAt)) return null;
  return Math.max(0, trade.closedAt - trade.openedAt);
}

export function observationFromJudgment(judgment: Judgment): ArenaObservation {
  const flow = judgment.flow === "up"
    ? "체결 매수 우세"
    : judgment.flow === "down"
      ? "체결 매도 우세"
      : judgment.flow === "flat"
        ? "체결 균형"
        : "체결 방향 없음";
  const pressure = judgment.pressure == null
    ? "호가 압력 없음"
    : judgment.pressure > 0.15
      ? "호가 매수 우세"
      : judgment.pressure < -0.15
        ? "호가 매도 우세"
        : "호가 균형";
  return {
    direction: judgment.direction,
    score: judgment.score,
    pressure: judgment.pressure,
    volatility: judgment.volatility,
    costBps: judgment.costBps,
    flow: judgment.flow,
    condition: `${flow}, ${pressure}`,
  };
}

export function excursionBps(side: Side, entry: number, extreme: number | null | undefined): number | null {
  if (!(entry > 0) || extreme == null || !Number.isFinite(extreme)) return null;
  const move = side === "long" ? (extreme - entry) / entry : (entry - extreme) / entry;
  return roundMoney(move * 10_000);
}

export function flatAccountMatches(input: {
  startingBalance: number;
  cash: number;
  openCount: number;
  closed: Array<Pick<ClosedTrade, "netPnl" | "entryFee"> & Partial<Pick<ClosedTrade, "grossPnl" | "exitFee" | "funding">>>;
}): { applicable: boolean; account: number; fromTrades: number; matches: boolean } {
  const fromTrades = roundMoney(input.closed.reduce((sum, trade) => sum + accountNet(trade), 0));
  const account = roundMoney(input.cash - input.startingBalance);
  if (input.openCount > 0) return { applicable: false, account, fromTrades, matches: false };
  return { applicable: true, account, fromTrades, matches: Math.abs(account - fromTrades) < 1e-6 };
}

export function textOrMissing(value: string | number | null | undefined, digits?: number): string {
  if (typeof value === "string") return value.length > 0 ? value : "기록 없음";
  if (typeof value === "number" && Number.isFinite(value)) {
    return digits == null ? String(value) : value.toFixed(digits);
  }
  return "기록 없음";
}
