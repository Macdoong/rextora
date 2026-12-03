import { describe, expect, it } from "vitest";
import type { OhlcvCandle } from "../src/lib/rextora/data/ohlcvTypes";
import { evaluateConditionNode } from "../src/lib/rextora/strategy/conditions/evaluator";
import { detectSupportResistance } from "../src/lib/rextora/strategy/conditions/supportResistance";

function candle(index: number, open: number, high: number, low: number, close: number): OhlcvCandle {
  const openTime = index * 60_000;
  return { openTime, closeTime: openTime + 59_999, open, high, low, close, volume: 1_000 };
}

const toleranceParams = {
  lookback: 4,
  minTouches: 1,
  tolerancePct: 0.2,
  zoneWidthPct: 0.2,
  volumeConfirmation: false,
  breakoutConfirmation: false,
  maxAgeBars: 10,
};

describe("R16 support/resistance tolerance boundaries", () => {
  it.each([
    {
      kind: "previous_high" as const,
      candles: [
        candle(0, 97, 98, 96, 97),
        candle(1, 98, 99, 97, 98),
        candle(2, 99, 100, 98, 99),
        candle(3, 99, 99.5, 98.5, 99),
        candle(4, 98, 99, 97, 98),
        candle(5, 99, 99.5, 98.5, 99),
        candle(6, 100, 100.2, 99.6, 99.8),
      ],
      conditionType: "previous_high",
    },
    {
      kind: "previous_low" as const,
      candles: [
        candle(0, 103, 104, 102, 103),
        candle(1, 102, 103, 101, 102),
        candle(2, 101, 102, 100, 101),
        candle(3, 101, 101.5, 100.5, 101),
        candle(4, 102, 103, 101, 102),
        candle(5, 101, 101.5, 100.5, 101),
        candle(6, 100, 100.4, 99.8, 100.2),
      ],
      conditionType: "previous_low",
    },
  ])("accepts the exact $kind price-tolerance edge in detector and canonical evaluator", ({ kind, candles, conditionType }) => {
    const bar = candles.length - 1;
    const result = detectSupportResistance(candles, bar, kind, toleranceParams);
    expect(result.hit).toBe(true);

    expect(evaluateConditionNode({
      id: `sr-${conditionType}-tolerance-boundary`,
      type: conditionType,
      category: "support_resistance",
      enabled: true,
      parameters: {
        lookback: toleranceParams.lookback,
        min_touches: toleranceParams.minTouches,
        tolerance_pct: toleranceParams.tolerancePct,
        zone_width_pct: toleranceParams.zoneWidthPct,
        volume_confirmation: toleranceParams.volumeConfirmation,
        breakout_confirmation: toleranceParams.breakoutConfirmation,
        max_age_bars: toleranceParams.maxAgeBars,
      },
      comparison: "true",
      value: true,
      validationStatus: "ok",
    }, { candles, bar })).toBe(true);
  });

  it.each([
    {
      kind: "previous_high" as const,
      candles: [
        candle(0, 97, 98, 96, 97),
        candle(1, 98, 99, 97, 98),
        candle(2, 99, 100, 98, 99),
        candle(3, 99, 99.5, 98.5, 99),
        candle(4, 98, 99, 97, 98),
        candle(5, 99, 99.5, 98.5, 99),
        candle(6, 100.1, 100.2001, 100, 100.2001),
      ],
    },
    {
      kind: "previous_low" as const,
      candles: [
        candle(0, 103, 104, 102, 103),
        candle(1, 102, 103, 101, 102),
        candle(2, 101, 102, 100, 101),
        candle(3, 101, 101.5, 100.5, 101),
        candle(4, 102, 103, 101, 102),
        candle(5, 101, 101.5, 100.5, 101),
        candle(6, 99.9, 100, 99.7999, 99.7999),
      ],
    },
  ])("rejects a $kind price just outside the configured tolerance", ({ kind, candles }) => {
    const bar = candles.length - 1;
    expect(detectSupportResistance(candles, bar, kind, toleranceParams).hit).toBe(false);
  });
});
