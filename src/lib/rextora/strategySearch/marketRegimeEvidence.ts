import type { OhlcvCandle } from "../data/ohlcvTypes";
import {
  hashCandleInput,
  type JobDataRegimeContextEvidence,
} from "./jobDataEvidence";

export const MARKET_REGIME_EVIDENCE_VERSION = "entry_market_regime_v2" as const;
export const MARKET_REGIME_LOOKBACK_DAYS = 30;
export const MARKET_REGIME_TREND_THRESHOLD = 0.1;
export const MARKET_REGIME_HIGH_VOLATILITY_THRESHOLD = 0.8;

export type MarketTrendState = "up" | "flat" | "down";
export type MarketVolatilityState = "high" | "normal";

export interface MarketRegimeTrade {
  entryTime?: number | string | null;
  netPnlUsdt?: number | null;
}

export interface MarketRegimeGroupSummary {
  key: `${MarketTrendState}_${MarketVolatilityState}`;
  trend: MarketTrendState;
  volatility: MarketVolatilityState;
  tradeCount: number;
  outcomeCount: number;
  entryMonthCount: number;
  netPnlUsdt: number;
  profitableTradeCount: number;
}

export interface MarketRegimeEvidence {
  version: typeof MARKET_REGIME_EVIDENCE_VERSION;
  /** Hash of evaluation-window candles only; never includes regime warmup data. */
  candleSha256: string;
  regimeContextEvidence: JobDataRegimeContextEvidence | null;
  lookbackDays: typeof MARKET_REGIME_LOOKBACK_DAYS;
  trendThreshold: typeof MARKET_REGIME_TREND_THRESHOLD;
  highVolatilityAnnualizedThreshold: typeof MARKET_REGIME_HIGH_VOLATILITY_THRESHOLD;
  asOfRule: "last_completed_utc_day_before_entry";
  tradeCount: number;
  classifiedTradeCount: number;
  unclassifiedTradeCount: number;
  missingOutcomeCount: number;
  regimes: MarketRegimeGroupSummary[];
}

export interface MarketRegimeWindowEvidence extends MarketRegimeEvidence {
  candidateId: string;
  paramsHash: string;
  symbol: string;
  timeframe: string;
  windowId: string;
  requestedFrom: number;
  requestedTo: number;
  engineCostModel: "safe_execution_price_v1" | "event_sequence_execution_price_v1" | "event_sequence_ledger_v0";
}

interface DailyClose {
  dayStart: number;
  closeTime: number;
  close: number;
}

function utcDayStart(ms: number): number {
  const date = new Date(ms);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

function timeMs(value: number | string | null | undefined): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function dailyCloses(candles: readonly OhlcvCandle[]): DailyClose[] {
  const byDay = new Map<number, DailyClose>();
  for (const candle of candles) {
    const closeTime = candle.closeTime;
    const openTime = candle.openTime;
    if (
      typeof closeTime !== "number" || !Number.isFinite(closeTime) ||
      !Number.isFinite(openTime) || closeTime < openTime
    ) continue;
    if (!(candle.close > 0) || !Number.isFinite(candle.close)) continue;
    const dayStart = utcDayStart(openTime);
    // A candle whose close timestamp has been backdated across UTC days must
    // never fill a prior day's regime input with a value formed in the future.
    // Cross-day bars are not daily-close evidence; the separately loaded 1h
    // regime context supplies complete UTC-day closes instead.
    if (utcDayStart(closeTime) !== dayStart) continue;
    const current = byDay.get(dayStart);
    if (!current || closeTime > current.closeTime) {
      byDay.set(dayStart, { dayStart, closeTime, close: candle.close });
    }
  }
  return [...byDay.values()].sort((a, b) => a.dayStart - b.dayStart);
}

function classifyEntry(
  entryTime: number,
  days: readonly DailyClose[],
): { trend: MarketTrendState; volatility: MarketVolatilityState } | null {
  const entryDay = utcDayStart(entryTime);
  // Regime inputs must be from complete UTC days strictly before the trade day.
  let low = 0;
  let high = days.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (days[mid]!.dayStart < entryDay) low = mid + 1;
    else high = mid;
  }
  const end = low - 1;
  const start = end - MARKET_REGIME_LOOKBACK_DAYS;
  if (start < 0) return null;

  const sample = days.slice(start, end + 1);
  if (sample.length !== MARKET_REGIME_LOOKBACK_DAYS + 1) return null;
  for (let index = 1; index < sample.length; index += 1) {
    if (sample[index]!.dayStart - sample[index - 1]!.dayStart !== 86_400_000) {
      return null;
    }
  }

  const startClose = sample[0]!.close;
  const endClose = sample.at(-1)!.close;
  const trendReturn = endClose / startClose - 1;
  const trend: MarketTrendState = trendReturn >= MARKET_REGIME_TREND_THRESHOLD
    ? "up"
    : trendReturn <= -MARKET_REGIME_TREND_THRESHOLD
      ? "down"
      : "flat";

  const returns = sample.slice(1).map((day, index) =>
    Math.log(day.close / sample[index]!.close),
  );
  if (returns.some((value) => !Number.isFinite(value))) return null;
  const mean = returns.reduce((sum, value) => sum + value, 0) / returns.length;
  const variance = returns.reduce((sum, value) => sum + (value - mean) ** 2, 0) / returns.length;
  const annualizedVolatility = Math.sqrt(variance * 365);
  if (!Number.isFinite(annualizedVolatility)) return null;

  return {
    trend,
    volatility: annualizedVolatility >= MARKET_REGIME_HIGH_VOLATILITY_THRESHOLD
      ? "high"
      : "normal",
  };
}

/**
 * Descriptive entry-regime attribution. Uses only completed UTC daily closes
 * before each entry and the canonical Backtest net PnL supplied by the caller;
 * this function does not calculate or modify trade PnL.
 */
export function buildMarketRegimeEvidence(input: {
  candles: readonly OhlcvCandle[];
  regimeContextCandles?: readonly OhlcvCandle[];
  regimeContextEvidence?: JobDataRegimeContextEvidence | null;
  trades: readonly MarketRegimeTrade[];
}): MarketRegimeEvidence {
  const regimeContextCandles = input.regimeContextCandles ?? [];
  const contextEvidence = input.regimeContextEvidence ?? null;
  if (
    contextEvidence?.status === "captured" &&
    (!Array.isArray(input.regimeContextCandles) ||
      contextEvidence.candleCount !== regimeContextCandles.length ||
      contextEvidence.candleSha256 !== hashCandleInput(regimeContextCandles))
  ) {
    throw new Error("MARKET_REGIME_CONTEXT_EVIDENCE_MISMATCH");
  }
  const days = dailyCloses([...regimeContextCandles, ...input.candles]);
  const groups = new Map<string, {
    trend: MarketTrendState;
    volatility: MarketVolatilityState;
    tradeCount: number;
    outcomeCount: number;
    entryMonths: Set<string>;
    netPnlUsdt: number;
    profitableTradeCount: number;
  }>();
  let classifiedTradeCount = 0;
  let unclassifiedTradeCount = 0;
  let missingOutcomeCount = 0;

  for (const trade of input.trades) {
    const entryMs = timeMs(trade.entryTime);
    if (entryMs == null) {
      unclassifiedTradeCount += 1;
      continue;
    }
    const state = classifyEntry(entryMs, days);
    if (!state) {
      unclassifiedTradeCount += 1;
      continue;
    }
    classifiedTradeCount += 1;
    const key = `${state.trend}_${state.volatility}`;
    const group = groups.get(key) ?? {
      ...state,
      tradeCount: 0,
      outcomeCount: 0,
      entryMonths: new Set<string>(),
      netPnlUsdt: 0,
      profitableTradeCount: 0,
    };
    group.tradeCount += 1;
    const entryDate = new Date(entryMs);
    group.entryMonths.add(`${entryDate.getUTCFullYear()}-${String(entryDate.getUTCMonth() + 1).padStart(2, "0")}`);
    if (typeof trade.netPnlUsdt === "number" && Number.isFinite(trade.netPnlUsdt)) {
      group.outcomeCount += 1;
      group.netPnlUsdt += trade.netPnlUsdt;
      if (trade.netPnlUsdt > 0) group.profitableTradeCount += 1;
    } else {
      missingOutcomeCount += 1;
    }
    groups.set(key, group);
  }

  return {
    version: MARKET_REGIME_EVIDENCE_VERSION,
    candleSha256: hashCandleInput(input.candles),
    regimeContextEvidence: contextEvidence ? { ...contextEvidence } : null,
    lookbackDays: MARKET_REGIME_LOOKBACK_DAYS,
    trendThreshold: MARKET_REGIME_TREND_THRESHOLD,
    highVolatilityAnnualizedThreshold: MARKET_REGIME_HIGH_VOLATILITY_THRESHOLD,
    asOfRule: "last_completed_utc_day_before_entry",
    tradeCount: input.trades.length,
    classifiedTradeCount,
    unclassifiedTradeCount,
    missingOutcomeCount,
    regimes: [...groups.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, group]) => ({
        key: key as MarketRegimeGroupSummary["key"],
        trend: group.trend,
        volatility: group.volatility,
        tradeCount: group.tradeCount,
        outcomeCount: group.outcomeCount,
        entryMonthCount: group.entryMonths.size,
        netPnlUsdt: Number(group.netPnlUsdt.toFixed(6)),
        profitableTradeCount: group.profitableTradeCount,
      })),
  };
}
