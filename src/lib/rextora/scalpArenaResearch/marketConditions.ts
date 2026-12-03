import type { CanonicalJudgmentInput } from "./parity";

export interface MarketConditionLabels {
  spread: "tight" | "normal" | "wide";
  volatility: "low" | "medium" | "high" | "unavailable";
  liquidity: "deep" | "shallow" | "unavailable";
  directionContext: "up" | "down" | "sideways" | "unavailable";
  experimental: true;
  usesFuturePrices: false;
}

/** Labels use only fields already present at the decision. They are not entry rules. */
export function labelMarketCondition(input: CanonicalJudgmentInput, volatility: number | null): MarketConditionLabels {
  const mid = (input.bid + input.ask) / 2;
  const spreadBps = mid > 0 ? ((input.ask - input.bid) / mid) * 10_000 : Number.POSITIVE_INFINITY;
  const spread = spreadBps < 2 ? "tight" : spreadBps < 8 ? "normal" : "wide";
  const volatilityLabel = volatility == null
    ? "unavailable"
    : volatility < 0.0005
      ? "low"
      : volatility < 0.0015
        ? "medium"
        : "high";
  const depth = (input.depthBidQty ?? 0) + (input.depthAskQty ?? 0);
  const liquidity = input.depthBidQty == null && input.depthAskQty == null
    ? "unavailable"
    : depth * mid >= 200
      ? "deep"
      : "shallow";
  const last = input.candles[input.candles.length - 1];
  const older = input.candles[input.candles.length - 6];
  const ret5 = last && older && older.close > 0 ? (last.close - older.close) / older.close : null;
  const directionContext = ret5 == null ? "unavailable" : ret5 > 0.0004 ? "up" : ret5 < -0.0004 ? "down" : "sideways";
  return {
    spread,
    volatility: volatilityLabel,
    liquidity,
    directionContext,
    experimental: true,
    usesFuturePrices: false,
  };
}
