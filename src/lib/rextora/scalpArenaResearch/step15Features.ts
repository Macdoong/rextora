import { ARENA_ASSUMED_TAKER_FEE } from "../scalpArena/constants";
import { judgeSymbol } from "../scalpArena/judgment";
import { clamp } from "../scalpArena/money";
import type { Judgment, SymbolMarket } from "../scalpArena/types";

export type AblationFeature = "book" | "taker" | "ret1" | "ret5" | "vwap";

export interface FeatureParts {
  pressure: number | null;
  taker: number | null;
  ret1: number | null;
  ret5: number | null;
  vwapGap: number | null;
  spreadBps: number | null;
  flowNow: number | null;
  flowPrev: number | null;
  volatility: number | null;
  topImbalance: number | null;
  micropriceGap: number | null;
  depthNotional: number | null;
}

const RET1_SCALE = 0.0015;
const RET5_SCALE = 0.003;
const VWAP_SCALE = 0.0012;

function tanh(value: number): number {
  if (value > 20) return 1;
  if (value < -20) return -1;
  const exp = Math.exp(2 * value);
  return (exp - 1) / (exp + 1);
}

function stdev(values: number[]): number {
  if (values.length < 2) return 0;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  return Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length);
}

/** Read-only view of the same inputs the frozen judgment uses. */
export function featureParts(market: SymbolMarket): FeatureParts {
  const mid = market.bid > 0 && market.ask > market.bid ? (market.bid + market.ask) / 2 : null;
  const pressure = market.depthBidQty != null && market.depthAskQty != null && market.depthBidQty + market.depthAskQty > 0
    ? (market.depthBidQty - market.depthAskQty) / (market.depthBidQty + market.depthAskQty)
    : market.bidQty + market.askQty > 0
      ? (market.bidQty - market.askQty) / (market.bidQty + market.askQty)
      : null;
  const last = market.candles[market.candles.length - 1];
  const prev = market.candles[market.candles.length - 2];
  const older = market.candles[market.candles.length - 6];
  const taker = last && last.volume > 0 ? (last.takerBuy - (last.volume - last.takerBuy)) / last.volume : null;
  const ret1 = prev && last && prev.close > 0 ? (last.close - prev.close) / prev.close : null;
  const ret5 = older && last && older.close > 0 ? (last.close - older.close) / older.close : null;
  let vwapNum = 0;
  let vwapDen = 0;
  for (const candle of market.candles.slice(-20)) {
    vwapNum += ((candle.high + candle.low + candle.close) / 3) * candle.volume;
    vwapDen += candle.volume;
  }
  const vwap = vwapDen > 0 ? vwapNum / vwapDen : null;
  const vwapGap = vwap != null && vwap > 0 && mid != null ? (mid - vwap) / vwap : null;
  const returns: number[] = [];
  for (let i = 1; i < market.candles.length; i += 1) {
    const before = market.candles[i - 1]?.close ?? 0;
    const current = market.candles[i]?.close ?? 0;
    if (before > 0 && current > 0) returns.push((current - before) / before);
  }
  const buy = market.tradeBuyQty;
  const sell = market.tradeSellQty;
  const topDenom = market.bidQty + market.askQty;
  const microDenom = market.bidQty + market.askQty;
  const micro = microDenom > 0 && market.ask > 0 && market.bid > 0
    ? (market.ask * market.bidQty + market.bid * market.askQty) / microDenom
    : null;
  const depth = (market.depthBidQty ?? 0) + (market.depthAskQty ?? 0);
  return {
    pressure,
    taker,
    ret1,
    ret5,
    vwapGap,
    spreadBps: mid != null && mid > 0 ? ((market.ask - market.bid) / mid) * 10_000 : null,
    flowNow: buy != null && sell != null && buy + sell > 0 ? (buy - sell) / (buy + sell) : null,
    flowPrev: market.previousTradeImbalance ?? null,
    volatility: returns.length >= 2 ? stdev(returns) : null,
    topImbalance: topDenom > 0 ? (market.bidQty - market.askQty) / topDenom : null,
    micropriceGap: micro != null && mid != null && mid > 0 ? (micro - mid) / mid : null,
    depthNotional: mid != null ? depth * mid : null,
  };
}

export function scoreFromParts(parts: FeatureParts, omit: AblationFeature | null): { score: number | null; direction: "long" | "short" | "wait"; eligible: boolean } {
  if (parts.spreadBps == null) return { score: null, direction: "wait", eligible: false };
  const book = omit === "book" ? 0 : parts.pressure ?? 0;
  const taker = omit === "taker" ? 0 : parts.taker ?? 0;
  const ret1 = omit === "ret1" ? 0 : parts.ret1 == null ? 0 : tanh(parts.ret1 / RET1_SCALE);
  const ret5 = omit === "ret5" ? 0 : parts.ret5 == null ? 0 : tanh(parts.ret5 / RET5_SCALE);
  const vwap = omit === "vwap" ? 0 : tanh((parts.vwapGap ?? 0) / VWAP_SCALE);
  const raw = clamp(0.34 * book + 0.24 * taker + 0.18 * ret1 + 0.14 * ret5 + 0.1 * vwap, -1, 1);
  const damp = (parts.volatility ?? 0) * 10_000 > 120 ? 0.55 : 1;
  const adjusted = raw * damp;
  const recentBps = Math.max(Math.abs(omit === "ret1" ? 0 : parts.ret1 ?? 0), Math.abs(omit === "ret5" ? 0 : parts.ret5 ?? 0)) * 10_000;
  const volBps = (parts.volatility ?? 0) * 10_000;
  const expected = Math.max(recentBps * Math.abs(adjusted), Math.abs(adjusted) * Math.max(volBps, 6));
  const costBps = parts.spreadBps + ARENA_ASSUMED_TAKER_FEE * 2 * 10_000;
  const fresh = parts.taker != null && parts.ret1 != null && parts.ret5 != null && parts.spreadBps < 12;
  let direction: "long" | "short" | "wait" = "wait";
  if (fresh && adjusted >= 0.45 && expected > costBps * 1.15) direction = "long";
  else if (fresh && adjusted <= -0.45 && expected > costBps * 1.15) direction = "short";
  return { score: adjusted, direction, eligible: direction !== "wait" };
}

export function officialJudgment(market: SymbolMarket, now: number): Judgment {
  return judgeSymbol(market, now, ARENA_ASSUMED_TAKER_FEE);
}

/** The omitted weight stays zero. The other weights are not scaled back up. */
export function ablatedDecision(market: SymbolMarket, now: number, omit: AblationFeature | null): {
  official: Judgment;
  score: number | null;
  direction: "long" | "short" | "wait";
  eligible: boolean;
} {
  const official = officialJudgment(market, now);
  const scored = scoreFromParts(featureParts(market), omit);
  if (omit == null) {
    return { official, score: official.score, direction: official.direction === "long" || official.direction === "short" ? official.direction : "wait", eligible: official.blockedReason == null && (official.direction === "long" || official.direction === "short") };
  }
  if (official.blockedReason) return { official, score: null, direction: "wait", eligible: false };
  return { official, score: scored.score, direction: scored.direction, eligible: scored.eligible };
}

export function imbalance(bid: number, ask: number): number | null {
  const total = bid + ask;
  return total > 0 ? (bid - ask) / total : null;
}

/** Change versus an earlier snapshot. This is not event-level order flow. */
export function snapshotImbalanceChange(now: number | null, earlier: number | null): number | null {
  if (now == null || earlier == null) return null;
  return now - earlier;
}

export function flowImbalance(buy: number, sell: number): number | null {
  const total = buy + sell;
  return total > 0 ? (buy - sell) / total : null;
}

export function priceReturn(from: number | null, to: number | null): number | null {
  if (from == null || to == null || !(from > 0) || !(to > 0)) return null;
  return (to - from) / from;
}
