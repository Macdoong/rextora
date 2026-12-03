import { describe, expect, it } from "vitest";
import { generateSyntheticCandles } from "../src/lib/rextora/data/ohlcvTypes";
import { findPivots } from "../src/lib/rextora/strategy/conditions/structure";
import {
  detectTrendLine,
  type TrendLineParams,
} from "../src/lib/rextora/strategy/conditions/trendLine";

const kinds = [
  "ascending_trend_line",
  "descending_trend_line",
  "support_trend_line",
  "resistance_trend_line",
] as const;

function detectTrendLineWithFullHistory(
  candles: ReturnType<typeof generateSyntheticCandles>,
  bar: number,
  kind: (typeof kinds)[number],
  params: TrendLineParams,
) {
  if (bar < 10) return { hit: false, line: null, broken: false };
  const pivots = findPivots(candles.slice(0, bar + 1), 3);
  const lows = pivots.filter((pivot) => pivot.kind === "low");
  const highs = pivots.filter((pivot) => pivot.kind === "high");
  let line: {
    kind: "ascending" | "descending" | "support" | "resistance";
    startIndex: number;
    endIndex: number;
    startPrice: number;
    endPrice: number;
    slope: number;
  } | null = null;

  if (kind === "ascending_trend_line" || kind === "support_trend_line") {
    if (lows.length < Math.max(2, params.minPivotCount)) return { hit: false, line: null, broken: false };
    const a = lows[lows.length - 2]!;
    const b = lows[lows.length - 1]!;
    if (b.price <= a.price) return { hit: false, line: null, broken: false };
    const slope = (b.price - a.price) / Math.max(1, b.index - a.index);
    if (slope < params.slopeMin || slope > params.slopeMax) return { hit: false, line: null, broken: false };
    line = {
      kind: kind === "support_trend_line" ? "support" : "ascending",
      startIndex: a.index,
      endIndex: b.index,
      startPrice: a.price,
      endPrice: b.price,
      slope,
    };
  } else {
    if (highs.length < Math.max(2, params.minPivotCount)) return { hit: false, line: null, broken: false };
    const a = highs[highs.length - 2]!;
    const b = highs[highs.length - 1]!;
    if (b.price >= a.price) return { hit: false, line: null, broken: false };
    const slope = (b.price - a.price) / Math.max(1, b.index - a.index);
    const absSlope = Math.abs(slope);
    if (absSlope < params.slopeMin || absSlope > params.slopeMax) return { hit: false, line: null, broken: false };
    line = {
      kind: kind === "resistance_trend_line" ? "resistance" : "descending",
      startIndex: a.index,
      endIndex: b.index,
      startPrice: a.price,
      endPrice: b.price,
      slope,
    };
  }

  if (bar - line.startIndex > params.maxAgeBars) return { hit: false, line: null, broken: false };
  const linePrice = (index: number) => {
    const dx = line!.endIndex - line!.startIndex || 1;
    return line!.startPrice + ((index - line!.startIndex) / dx) * (line!.endPrice - line!.startPrice);
  };
  let touches = 0;
  for (let index = line.startIndex; index <= bar; index += 1) {
    const price = linePrice(index);
    const reference = line.kind === "resistance" || line.kind === "descending"
      ? candles[index]!.high
      : candles[index]!.low;
    if (Math.abs(reference - price) / Math.max(price, 1e-9) <= params.tolerancePct / 100) touches += 1;
  }
  if (touches < params.minTouchCount) return { hit: false, line, broken: false };
  const price = linePrice(bar);
  const candle = candles[bar]!;
  const support = line.kind === "support" || line.kind === "ascending";
  let broken = false;
  if (params.breakoutByClose) broken = support ? candle.close < price : candle.close > price;
  if (params.breakoutByWick) broken = broken || (support ? candle.low < price : candle.high > price);
  const near = Math.abs((support ? candle.low : candle.high) - price) / Math.max(price, 1e-9) <= params.tolerancePct / 100;
  let hit = near && !broken;
  if (params.retestRequired && broken) {
    const previous = candles[bar - 1]!;
    const previousPrice = linePrice(bar - 1);
    const previousBroke = support ? previous.close < previousPrice : previous.close > previousPrice;
    hit = previousBroke && near;
  }
  if (params.confirmationCandles > 0 && hit) hit = bar >= line.endIndex + params.confirmationCandles;
  return { hit, line, broken };
}

describe("Trendline detector bounded lookback", () => {
  it("matches the prior full-history detector for all trendline kinds and age boundaries", () => {
    const candles = generateSyntheticCandles(320, 50, 0.002);
    const base: Omit<TrendLineParams, "maxAgeBars"> = {
      minPivotCount: 2,
      minTouchCount: 1,
      slopeMin: -10,
      slopeMax: 10,
      tolerancePct: 5,
      breakoutByClose: true,
      breakoutByWick: false,
      confirmationCandles: 2,
      retestRequired: false,
    };

    for (const maxAgeBars of [12, 48, 160, 400]) {
      const params = { ...base, maxAgeBars };
      for (const kind of kinds) {
        for (let bar = 10; bar < candles.length; bar += 1) {
          expect(detectTrendLine(candles, bar, kind, params)).toEqual(
            detectTrendLineWithFullHistory(candles, bar, kind, params),
          );
        }
      }
    }
  });

  it("does not read candles after the evaluated bar", () => {
    const candles = generateSyntheticCandles(180, 50, 0.002);
    const bar = 140;
    const params: TrendLineParams = {
      minPivotCount: 2,
      minTouchCount: 1,
      slopeMin: -10,
      slopeMax: 10,
      tolerancePct: 5,
      breakoutByClose: false,
      breakoutByWick: false,
      confirmationCandles: 0,
      retestRequired: false,
      maxAgeBars: 35,
    };
    const futureChanged = candles.map((candle, index) => index <= bar
      ? candle
      : { ...candle, high: candle.high * 2, low: candle.low / 2, close: candle.close * 1.5 });

    for (const kind of kinds) {
      expect(detectTrendLine(futureChanged, bar, kind, params)).toEqual(
        detectTrendLine(candles, bar, kind, params),
      );
    }
  });
});
