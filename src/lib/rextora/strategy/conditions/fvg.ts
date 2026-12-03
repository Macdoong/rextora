import type { OhlcvCandle } from "../../data/ohlcvTypes";

export interface FvgParams {
  minGapAbs: number;
  minGapPct: number;
  atrRelativeMult: number;
  partialFillPct: number;
  fullFillInvalidates: boolean;
  maxAgeBars: number;
  firstTouchOnly: boolean;
  entryInsideGap: boolean;
  invalidateOnCloseThrough: boolean;
}

export interface FvgZone {
  createdAt: number;
  high: number;
  low: number;
  side: "bullish" | "bearish";
}

function meetsMinimumGapSize(
  gap: number,
  midpoint: number,
  atr: number,
  params: FvgParams,
): boolean {
  const absoluteEnabled = params.minGapAbs > 0;
  const percentageEnabled = params.minGapPct > 0;
  const atrRelativeEnabled = params.atrRelativeMult > 0;
  if (!absoluteEnabled && !percentageEnabled && !atrRelativeEnabled) return true;

  return (
    (absoluteEnabled && gap >= params.minGapAbs) ||
    (percentageEnabled && gap / Math.max(midpoint, 1e-9) >= params.minGapPct / 100) ||
    (atrRelativeEnabled && gap >= params.atrRelativeMult * Math.max(atr, 1e-9))
  );
}

/**
 * Exact FVG rules (3-candle imbalance):
 * Bullish FVG at i: candle[i-2].high < candle[i].low  → gap [candle[i-2].high, candle[i].low]
 * Bearish FVG at i: candle[i-2].low > candle[i].high → gap [candle[i].high, candle[i-2].low]
 * Size filters: abs gap, % of mid, or ATR-relative. When atrByBar is supplied,
 * ATR-relative size is measured against the candidate FVG's creation bar;
 * scalar-only callers retain their legacy evaluation-bar ATR behavior.
 * Age: bar - createdAt <= maxAgeBars.
 * Partial fill: price enters gap by partialFillPct of gap width.
 * Full fill: a later candle's wick reaches the far edge of the gap → invalidate if fullFillInvalidates.
 * Close-through: a later candle closes beyond the far edge → invalidate if invalidateOnCloseThrough.
 * firstTouchOnly / entryInsideGap analogous to OB.
 */
export function detectFvg(
  candles: OhlcvCandle[],
  bar: number,
  atr: number,
  side: "bullish" | "bearish",
  params: FvgParams,
  atrByBar?: readonly number[],
): { hit: boolean; zone: FvgZone | null } {
  if (bar < 2) return { hit: false, zone: null };
  let zone: FvgZone | null = null;
  const start = Math.max(2, bar - params.maxAgeBars);

  for (let i = bar; i >= start; i -= 1) {
    const a = candles[i - 2];
    const c = candles[i];
    const candidateAtr = atrByBar?.[i];
    const candidateVolatility = typeof candidateAtr === "number" && Number.isFinite(candidateAtr)
      ? candidateAtr
      : atr;
    if (side === "bullish" && a.high < c.low) {
      const low = a.high;
      const high = c.low;
      const mid = (low + high) / 2;
      const gap = high - low;
      const ok = meetsMinimumGapSize(gap, mid, candidateVolatility, params);
      if (ok) {
        zone = { createdAt: i, high, low, side: "bullish" };
        break;
      }
    }
    if (side === "bearish" && a.low > c.high) {
      const high = a.low;
      const low = c.high;
      const mid = (low + high) / 2;
      const gap = high - low;
      const ok = meetsMinimumGapSize(gap, mid, candidateVolatility, params);
      if (ok) {
        zone = { createdAt: i, high, low, side: "bearish" };
        break;
      }
    }
  }

  if (!zone) return { hit: false, zone: null };
  if (bar - zone.createdAt > params.maxAgeBars) return { hit: false, zone: null };
  // A gap cannot be retested on the candle that creates it. Preserve the
  // candidate zone for chart/context consumers, but never emit an entry signal.
  if (bar <= zone.createdAt) return { hit: false, zone };

  const cur = candles[bar];
  const width = Math.max(zone.high - zone.low, 1e-9);

  const postCreationCandles = candles.slice(zone.createdAt + 1, bar + 1);
  if (params.fullFillInvalidates) {
    const hasFullyFilled = postCreationCandles.some((candle) => zone.side === "bullish"
      ? candle.low <= zone.low
      : candle.high >= zone.high);
    if (hasFullyFilled) return { hit: false, zone: null };
  }

  if (params.invalidateOnCloseThrough) {
    const invalidationLevel = zone.side === "bullish" ? zone.low : zone.high;
    const hasClosedThrough = postCreationCandles.some((candle) => zone.side === "bullish"
        ? candle.close < invalidationLevel
        : candle.close > invalidationLevel);
    if (hasClosedThrough) return { hit: false, zone: null };
  }

  const overlaps = cur.low <= zone.high && cur.high >= zone.low;
  if (!overlaps) return { hit: false, zone };

  const fillDepth =
    zone.side === "bullish"
      ? Math.max(0, zone.high - Math.min(cur.low, zone.high))
      : Math.max(0, Math.max(cur.high, zone.low) - zone.low);
  const filledEnough = fillDepth / width >= params.partialFillPct / 100;

  let hit = filledEnough;
  if (params.entryInsideGap) {
    // The close-location option is an additional gate; it must not replace
    // the separately configured minimum wick penetration depth.
    hit = hit && cur.close >= zone.low && cur.close <= zone.high;
  }
  if (params.firstTouchOnly) {
    let earlier = false;
    for (let j = zone.createdAt + 1; j < bar; j += 1) {
      const cj = candles[j];
      if (cj.low <= zone.high && cj.high >= zone.low) {
        earlier = true;
        break;
      }
    }
    if (earlier) hit = false;
  }
  return { hit, zone };
}
